require('dotenv').config();
const wa = require('@open-wa/wa-automate');
const fs = require('fs');
const path = require('path');
const express = require('express');
const app = express();
const port = process.env.PORT;

// Restore file sesi dari Environment Variable jika belum ada di disk
const sessionFilePath = path.join(__dirname, 'WELCOME_BOT.data.json');
if (process.env.SESSION_DATA_JSON && !fs.existsSync(sessionFilePath)) {
    fs.writeFileSync(sessionFilePath, process.env.SESSION_DATA_JSON, 'utf8');
    console.log('File sesi WELCOME_BOT.data.json berhasil dipulihkan dari Environment Variable.');
}

const TARGET_GROUPS = (process.env.TARGET_GROUP_ID || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);

// Menyimpan daftar member baru sementara per grup
const pendingWelcome = new Map();

// Pengaturan jeda tetap: 3 menit (dalam milidetik)
// Ubah angka 3 sesuai kebutuhan (misal: 2 untuk 2 menit, 5 untuk 5 menit)
const WELCOME_DELAY = process.env.WELCOME_DELAY_MINUTES * 60 * 1000;

let waClient = null;

app.get('/health', (req, res) => {
    res.status(200).json({
        web: 'ok',
        openwa: waClient ? 'ready' : 'connecting'
    });
});

app.listen(port, '0.0.0.0', () => {
    console.log(`Health check server listening on 0.0.0.0:${port}`);
});

wa.create({
    sessionId: "WELCOME_BOT",
    sessionDataPath: "./session-data",
    executablePath: process.env.PUPPETEER_EXECUTABLE_PATH || undefined,
    multiDevice: true,
    authTimeout: 60,
    blockCrashLogs: true,
    disableSpins: true,
    headless: true,
    logConsole: false,
    popup: false,
    qrTimeout: 0,
    cacheEnabled: false,
    chromiumArgs: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
        '--disable-gpu',
        '--no-zygote',
        '--single-process',
        '--disable-extensions',
        '--disable-background-networking',
        '--disable-sync',
        '--disable-default-apps',
        '--mute-audio',
        '--js-flags=--max-old-space-size=256'
    ]
}).then(client => {
    waClient = client; // Isi variabel global setelah siap
    start(client);
}).catch(err => {
    console.error('Gagal inisialisasi WA:', err);
});

async function start(client) {
    console.log('Bot siap! Mengambil daftar grup...\n');

    // Ambil semua chat, lalu filter khusus grup saja
    const allChats = await client.getAllChats();
    const groups = allChats.filter(chat => chat.isGroup || chat.id.endsWith('@g.us'));
    
    console.log('=== DAFTAR GRUP BOT ===');
    groups.forEach((group, index) => {
        console.log(`${index + 1}. Nama: ${group.name}`);
        console.log(`   ID  : ${group.id}`);
        console.log('-----------------------');
    });

    console.log('Current group ids', TARGET_GROUPS);

    client.onGlobalParticipantsChanged(async (event) => {
        if (event.action === 'add' || event.action === 'invite') {
            const chatId = event.chat;

            // Abaikan jika grup tidak terdaftar di TARGET_GROUP_ID (.env)
            if (!TARGET_GROUPS.includes(chatId)) return;

            const newMemberId = event.who;

            const botNumber = await client.getHostNumber();
            if (newMemberId.includes(botNumber)) return;

            handleNewMember(client, chatId, newMemberId);
        }
    });
}

function handleNewMember(client, chatId, memberId) {
    if (!pendingWelcome.has(chatId)) {
        console.log(`[${chatId}] Member baru terdeteksi. Menunggu ${WELCOME_DELAY / 60000} menit...`);

        const timer = setTimeout(async () => {
            await sendBatchWelcome(client, chatId);
        }, WELCOME_DELAY);

        pendingWelcome.set(chatId, {
            members: [memberId],
            timer: timer
        });
    } else {
        const groupData = pendingWelcome.get(chatId);
        
        if (!groupData.members.includes(memberId)) {
            groupData.members.push(memberId);
            console.log(`[${chatId}] Menambahkan ${memberId} ke antrean. Total antrean: ${groupData.members.length}`);
        }
    }
}

// Helper function untuk membuat jeda waktu (dalam milidetik)
const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

async function sendBatchWelcome(client, chatId) {
    const groupData = pendingWelcome.get(chatId);
    if (!groupData || groupData.members.length === 0) return;

    pendingWelcome.delete(chatId);

    const members = groupData.members;
    const mentionsText = members.map(id => `@${id.split('@')[0]}`).join(' ');

    const welcomeMessage = 
`*#Buku Tamu New Member ORCA#*

Welcome Om/Tante ${mentionsText}
Silakan perkenalan diri...

Untuk mempermudah sapaan di Grup Nasional, add member tagmu dengan format:
 *[Nama panggilan | Kode Region - No. ID]*

- Contoh: Budi | BTEN - 9876
- Kode region & No. ID cek di *orcaev.id*

_Note: Datang dan pergi harap infokan di Grup Nasional. Ingat add member tagnya ya. *No update 1X24 jam = Banned.*_


Welcome di kawanan ORCA, dan siapkan energimu untuk terlibat di serunya agenda ke depan! 🔥🔥🔥

Regards,
Tim Admin ORCA 🫍`;

    const bannerCaption = 'berikut tutorial pengisian member tag 🙏🏻';

    const imagePath = path.join(__dirname, 'welcome-banner.jpg');

    try {
        // 1. Tandai chat grup sudah dibaca (pengganti simulateTyping)
        await client.sendSeen(chatId);

        // 2. Kirim teks sambutan
        await client.sendTextWithMentions(chatId, welcomeMessage);

        // 3. Beri jeda 2 detik sebelum mengirim gambar banner
        await sleep(2000);
        await client.sendImage(chatId, imagePath, 'welcome-banner.jpg', { caption: bannerCaption });

        console.log(`[${chatId}] Berhasil mengirim welcome message & banner untuk ${members.length} member.`);
    } catch (error) {
        // Pastikan status mengetik dimatikan jika terjadi error di tengah jalan
        console.error(`[${chatId}] Gagal mengirim pesan sambutan:`, error);
    }
}
