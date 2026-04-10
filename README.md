# Huawei ESM Battery to MQTT (Home Assistant)

This Node.js script allows real-time telemetry reading from Huawei ESM batteries (such as the ESM-48150B1 model) via Modbus RTU (RS485) and sends it to an MQTT broker.

It is specifically designed to integrate with **Home Assistant** using **MQTT Auto-Discovery**, meaning the battery will automatically appear as a device with all its sensors without manual configuration.

## Features

*   **Huawei Authentication**: Implements the proprietary 3-step sequence required to unlock communication with the battery.
*   **Home Assistant Discovery**: Automatically creates a device with sensors for Voltage, Current, SOC, SOH, etc.
*   **Resilience**: Persistent reconnection logic for the serial port (in case of USB adapter disconnection) and the MQTT broker.
*   **Self-Healing**: If 3 consecutive reading failures are detected (timeouts or noise), the script automatically restarts the connection and Huawei authentication.
*   **Flexible Configuration**: All parameters are adjustable via a `.env` file.

## Requirements

*   Node.js (v16 or higher recommended).
*   RS485 to USB adapter connected to the battery (Pins 1/2 or 7/8 depending on the Huawei model).
*   MQTT Broker (such as the Home Assistant Mosquitto addon).

## Installation

1.  Install dependencies:
    ```bash
    npm install
    ```

## Configuration

Create or edit the `.env` file in the root folder. Here are the default values:

```env
# Serial Port
SERIAL_PORT=COM8          # Or /dev/ttyUSBX on Linux
BAUD_RATE=9600
SLAVE_ID=214              # Battery Modbus ID
TIMEOUT=2000              # Response timeout (ms)

# MQTT (Home Assistant)
MQTT_HOST=192.168.1.50    # Your Home Assistant/MQTT server IP
MQTT_PORT=1883
MQTT_USER=your_user       # MQTT Username
MQTT_PASS=your_password   # MQTT Password
MQTT_BASE_TOPIC=huawei_battery_214

# Polling
POLL_INTERVAL=5000        # Time between readings (ms)
```

## Usage

To start the service:

```bash
node index.js
```

You will see a real-time log in the console similar to:
`[14:30:05] SOC: 85% | V: 53.42V | A: 10.50A`

## Docker Deployment

To run as a container (ideal for Raspberry Pi or Home Assistant OS):

```bash
docker compose up -d --build
```

## Home Assistant Integration

Once the script is running and connected to MQTT:

1.  Go to your Home Assistant.
2.  Navigate to **Settings > Devices & Services**.
3.  Under the **MQTT** integration, you will see a new device called **"Huawei Battery 214"**.
4.  The device includes the following sensors:
    *   **Voltage**: Current terminal voltage.
    *   **Pack Voltage**: Internal cell pack voltage.
    *   **Current**: Amperage (positive is charging, negative is discharging).
    *   **SOC**: State of Charge percentage.
    *   **SOH**: State of Health of the battery.
    *   **State**: Binary state (Charging, Discharging, or Idle).

## Technical Notes

*   The script uses Huawei's custom **FC41** function to obtain the serial number and model during startup.
*   Telemetry is read via **FC03** from register 0 (7-register read).
*   If you change the `SLAVE_ID` in the `.env`, the script will automatically reconfigure for that ID on the next start.
