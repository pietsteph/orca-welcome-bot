FROM node:22-bookworm-slim

# Instal zstd, Chromium, dan library sistem yang dibutuhkan Puppeteer & @open-wa/wa-automate
RUN apt-get update && apt-get install -y \
    zstd \
    chromium \
    fonts-liberation \
    libnss3 \
    libatk-bridge2.0-0 \
    libdrm2 \
    libxkbcommon0 \
    libgbm1 \
    libasound2 \
    ca-certificates \
    --no-install-recommends \
    && rm -rf /var/lib/apt/lists/*

# Arahkan Puppeteer menggunakan Chromium sistem yang baru diinstal
ENV PUPPETEER_SKIP_CHROMIUM_DOWNLOAD=true
ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/chromium

WORKDIR /app

# Salin package.json dan instal dependensi Node
COPY package*.json ./
RUN npm install --omit=dev

# Salin seluruh kode bot (index.js, welcome-banner.jpg, dll)
COPY . .

# Jalankan bot
CMD ["node", "--max-old-space-size=200", "index.js"]