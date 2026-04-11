require('dotenv').config();
const { SerialPort } = require('serialport');
const mqtt = require('mqtt');

const CONFIG = {
    serial: {
        path: process.env.SERIAL_PORT || 'COM8',
        baudRate: parseInt(process.env.BAUD_RATE) || 9600,
        dataBits: parseInt(process.env.DATA_BITS) || 8,
        parity: process.env.PARITY || 'none',
        stopBits: parseInt(process.env.STOP_BITS) || 1,
        slaveId: parseInt(process.env.SLAVE_ID) || 214,
        timeout: parseInt(process.env.TIMEOUT) || 2000
    },
    mqtt: {
        host: process.env.MQTT_HOST || 'homeassistant.local',
        port: parseInt(process.env.MQTT_PORT) || 1883,
        user: process.env.MQTT_USER,
        pass: process.env.MQTT_PASS,
        baseTopic: process.env.MQTT_BASE_TOPIC || 'huawei_battery_214'
    },
    pollInterval: parseInt(process.env.POLL_INTERVAL) || 5000,
    reconnectDelay: 10000
};

const mqttClient = mqtt.connect(`mqtt://${CONFIG.mqtt.host}:${CONFIG.mqtt.port}`, {
    username: CONFIG.mqtt.user,
    password: CONFIG.mqtt.pass,
    reconnectPeriod: 5000
});

mqttClient.on('connect', () => {
    console.log(`[MQTT] Connected to ${CONFIG.mqtt.host}`);
    setupHomeAssistantDiscovery();
});

mqttClient.on('reconnect', () => console.log('[MQTT] Attempting to reconnect to broker...'));
mqttClient.on('offline', () => console.warn('[MQTT] Client is offline (lost connection to broker)'));
mqttClient.on('error', (err) => console.error('[MQTT] Error:', err.message));

function setupHomeAssistantDiscovery() {
    const batteryId = CONFIG.serial.slaveId;
    const device = {
        identifiers: [`huawei_battery_${batteryId}`],
        name: `Huawei Battery ${batteryId}`,
        model: "ESM-48150B1",
        manufacturer: "Huawei"
    };

    const sensors = [
        { name: "Voltage", unit: "V", device_class: "voltage", value_template: "{{ value_json.telemetry.battery_voltage }}" },
        { name: "Pack Voltage", unit: "V", device_class: "voltage", value_template: "{{ value_json.telemetry.pack_voltage }}" },
        { name: "Current", unit: "A", device_class: "current", value_template: "{{ value_json.telemetry.current }}" },
        { name: "SOC", unit: "%", device_class: "battery", value_template: "{{ value_json.telemetry.soc }}" },
        { name: "SOH", unit: "%", value_template: "{{ value_json.telemetry.soh }}" },
        { name: "State", value_template: "{{ value_json.telemetry.state }}" }
    ];

    sensors.forEach(s => {
        const sensorId = `${CONFIG.mqtt.baseTopic}_${s.name.toLowerCase().replace(' ', '_')}`;
        mqttClient.publish(`homeassistant/sensor/${sensorId}/config`, JSON.stringify({
            name: s.name,
            unique_id: sensorId,
            state_topic: `${CONFIG.mqtt.baseTopic}/state`,
            unit_of_measurement: s.unit,
            device_class: s.device_class,
            value_template: s.value_template,
            device: device
        }), { retain: true });
    });
}

function computeCRC16(buffer) {
    let crc = 0xFFFF;
    for (let i = 0; i < buffer.length; i++) {
        crc ^= buffer[i];
        for (let j = 0; j < 8; j++) {
            if (crc & 0x0001) crc = (crc >> 1) ^ 0xA001;
            else crc >>= 1;
        }
    }
    const res = Buffer.alloc(2);
    res.writeUInt16LE(crc);
    return res;
}

function createRequest(slaveId, func, data) {
    const base = Buffer.concat([Buffer.from([slaveId, func]), Buffer.from(data)]);
    return Buffer.concat([base, computeCRC16(base)]);
}

async function sendAndReceive(port, request, expectedLen = null) {
    return new Promise((resolve, reject) => {
        if (!port.isOpen) return reject(new Error('Port is closed'));

        const timeout = setTimeout(() => {
            port.removeAllListeners('data');
            reject(new Error('Modbus Timeout'));
        }, CONFIG.serial.timeout);

        let response = Buffer.alloc(0);
        const onData = (data) => {
            response = Buffer.concat([response, data]);
            if (expectedLen && response.length >= expectedLen) {
                clearTimeout(timeout);
                port.removeListener('data', onData);
                resolve(response);
            }
        };

        port.on('data', onData);
        port.write(request, (err) => {
            if (err) {
                clearTimeout(timeout);
                port.removeListener('data', onData);
                reject(err);
            }
        });

        if (!expectedLen) {
            setTimeout(() => {
                clearTimeout(timeout);
                port.removeListener('data', onData);
                resolve(response);
            }, 500);
        }
    });
}

async function authenticate(port) {
    const slave = CONFIG.serial.slaveId;
    await sendAndReceive(port, createRequest(slave, 0x03, [0x01, 0x06, 0x00, 0x01]), 7);
    const now = new Date();
    const timeData = [0x10, 0x00, 0x00, 0x06, 0x0C, (now.getFullYear() >> 8) & 0xFF, now.getFullYear() & 0xFF, 0x00, now.getMonth() + 1, 0x00, now.getDate(), 0x00, now.getHours(), 0x00, now.getMinutes(), 0x00, now.getSeconds()];
    await sendAndReceive(port, createRequest(slave, 0x10, timeData), 8);
    await sendAndReceive(port, createRequest(slave, 0x41, [0x05, 0x01, 0x04]), 9);
}

async function getDeviceInfo(port) {
    const slave = CONFIG.serial.slaveId;
    let combinedText = "";
    for (let i = 0; i < 6; i++) {
        const resp = await sendAndReceive(port, createRequest(slave, 0x41, [0x06, 0x03, 0x04, 0x00, i]));
        if (resp.length > 9) combinedText += resp.subarray(7, resp.length - 2).toString('utf8').replace(/[^\x20-\x7E\n\r\t]/g, '');
    }
    const patterns = { manufacturer: /VendorName=([^\r\n]+)/, model: /BoardType=([^\r\n]+)|Model=([^\r\n]+)/, serial: /BarCode=([^\r\n]+)/, manufactured_date: /Manufactured=([^\r\n]+)/ };
    const info = {};
    for (const [key, pattern] of Object.entries(patterns)) {
        const match = combinedText.match(pattern);
        if (match) info[key] = (match[1] || match[2] || "").trim();
    }
    return info;
}

async function getTelemetry(port) {
    const slave = CONFIG.serial.slaveId;
    const resp = await sendAndReceive(port, createRequest(slave, 0x03, [0x00, 0x00, 0x00, 0x07]), 19);
    if (resp.length >= 19 && resp[1] === 0x03) {
        const regs = [];
        for (let i = 0; i < 7; i++) regs.push(resp.readUInt16BE(3 + i * 2));
        let currentRaw = regs[2];
        if (currentRaw > 32767) currentRaw -= 65536;
        const currentVal = parseFloat((currentRaw * 0.01).toFixed(2));

        const battery_voltage = parseFloat((regs[0] * 0.01).toFixed(2));
        const pack_voltage = parseFloat((regs[1] * 0.01).toFixed(2));
        const soc = regs[3];
        const soh = regs[4];

        const telemetry = {
            state: currentVal > 0.05 ? "Charging" : (currentVal < -0.05 ? "Discharging" : "Idle")
        };

        if (battery_voltage >= 30 && battery_voltage <= 70) telemetry.battery_voltage = battery_voltage;
        if (pack_voltage >= 30 && pack_voltage <= 70) telemetry.pack_voltage = pack_voltage;
        if (currentVal >= -100 && currentVal <= 100) telemetry.current = currentVal;
        if (soc >= 0 && soc <= 100) telemetry.soc = soc;
        if (soh >= 0 && soh <= 100) telemetry.soh = soh;

        return telemetry;
    }
    throw new Error("Invalid telemetry response");
}

async function startService() {
    console.log(`[SERIAL] Attempting to open ${CONFIG.serial.path}...`);
    const port = new SerialPort({
        path: CONFIG.serial.path,
        baudRate: CONFIG.serial.baudRate,
        dataBits: CONFIG.serial.dataBits,
        parity: CONFIG.serial.parity,
        stopBits: CONFIG.serial.stopBits,
        autoOpen: false
    });

    let pollIntervalObj = null;
    let consecutiveErrors = 0;

    const cleanup = async () => {
        if (pollIntervalObj) clearInterval(pollIntervalObj);
        if (port.isOpen) {
            console.log("[SERIAL] Closing port for restart...");
            await new Promise(r => port.close(r));
        }
    };

    try {
        await new Promise((resolve, reject) => port.open(err => err ? reject(err) : resolve()));
        console.log("[SERIAL] Port opened successfully.");

        console.log("[HUAWEI] Authenticating...");
        await authenticate(port);

        const deviceInfo = await getDeviceInfo(port);
        console.log(`[HUAWEI] Connected to: ${deviceInfo.model} (S/N: ${deviceInfo.serial})`);

        consecutiveErrors = 0;
        pollIntervalObj = setInterval(async () => {
            try {
                const telemetry = await getTelemetry(port);
                consecutiveErrors = 0;

                const payload = { device_info: deviceInfo, telemetry, status: "Success", timestamp: new Date().toISOString() };
                console.log(payload);
                mqttClient.publish(`${CONFIG.mqtt.baseTopic}/state`, JSON.stringify(payload));
            } catch (err) {
                consecutiveErrors++;
                console.error(`\n[ERROR] Polling failed (${consecutiveErrors}/3):`, err.message);

                if (consecutiveErrors >= 3) {
                    console.error("[ERROR] Too many consecutive failures. Restarting service...");
                    await cleanup();
                    setTimeout(startService, CONFIG.reconnectDelay);
                }
            }
        }, CONFIG.pollInterval);

        port.on('close', async () => {
            console.warn("[SERIAL] Port closed unexpectedly.");
            await cleanup();
            setTimeout(startService, CONFIG.reconnectDelay);
        });

    } catch (err) {
        console.error("[FATAL] Initialization error:", err.message);
        await cleanup();
        console.log(`[RETRY] Waiting ${CONFIG.reconnectDelay / 1000}s to retry...`);
        setTimeout(startService, CONFIG.reconnectDelay);
    }
}

startService();
