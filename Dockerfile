# Usar una imagen ligera de Node.js con Alpine
FROM node:20-alpine

# Instalar dependencias del sistema necesarias para compilar módulos nativos (serialport)
RUN apk add --no-cache \
    python3 \
    make \
    g++ \
    linux-headers \
    udev

# Crear directorio de trabajo
WORKDIR /app

# Copiar archivos de dependencias
COPY package*.json ./

# Instalar dependencias de producción
RUN npm install --production

# Copiar el resto del código
COPY . .

# Ejecutar la aplicación
CMD ["node", "index.js"]
