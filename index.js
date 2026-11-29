import makeWASocket, {
    useMultiFileAuthState,
    DisconnectReason,
    fetchLatestBaileysVersion
} from '@whiskeysockets/baileys';
import pino from 'pino';
import express from 'express';
import QRCode from 'qrcode';
import fs from 'fs';
import path from 'path';
import { fileURLToPath } from 'url';
import 'dotenv/config';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

// Konfigurasi dari .env
const TARGET_GROUPS = (process.env.TARGET_GROUP_ID || '')
    .split(',')
    .map(id => id.trim())
    .filter(Boolean);
const DELAY_MS = (Number(process.env.WELCOME_DELAY_MINUTES) || 3) * 60 * 1000;
const PORT = process.env.PORT || 10000;
const BASE_URL = process.env.RENDER_EXTERNAL_URL || `http://localhost:${PORT}`;
const AUTH_FOLDER = path.join(__dirname, 'auth_info_baileys');

// Restore sesi dari Environment Variable (opsional untuk Render jika sesi di-encode Base64)
if (process.env.BAILEYS_CREDS_BASE64 && !fs.existsSync(AUTH_FOLDER)) {
    fs.mkdirSync(AUTH_FOLDER, { recursive: true });
    const credsJson = Buffer.from(process.env.BAILEYS_CREDS_BASE64, 'base64').toString('utf-8');
    fs.writeFileSync(path.join(AUTH_FOLDER, 'creds.json'), credsJson);
    console.log('Sesi creds.json berhasil di-restore dari Environment Variable.');
}

// State global untuk HTTP server & batching
let waConnected = false;
let latestQrDataUrl = null;
const pendingBatches = new Map(); // groupId -> { members: Set<string>, timer: NodeJS.Timeout }

// 1. Jalankan Express Server lebih dulu agar Render langsung mendeteksi port terbuka
const app = express();

app.get('/health', (req, res) => {
    res.status(200).json({
        web: 'ok',
        baileys: waConnected ? 'ready' : 'connecting',
        memoryMB: Math.round(process.memoryUsage().rss / 1024 / 1024)
    });
});

app.get('/qr', (req, res) => {
    if (waConnected) {
        return res.send('<h3>ORCA Bot sudah terhubung ke WhatsApp!</h3>');
    }
    if (!latestQrDataUrl) {
        return res.send('<h3>QR Code belum siap, refresh halaman ini dalam 3 detik...</h3>');
    }
    res.send(`
        <div style="text-align:center; font-family:sans-serif; margin-top:40px;">
            <h2>Scan QR Code ORCA Bot (Baileys)</h2>
            <img src="${latestQrDataUrl}" style="width:300px; height:300px;" />
        </div>
    `);
});

app.listen(PORT, '0.0.0.0', () => {
    console.log(`Server aktif di 0.0.0.0:${PORT} (Target grup: ${TARGET_GROUPS.join(', ')})`);
});

// 2. Fungsi utama koneksi Baileys
async function connectToWhatsApp() {
    const { state, saveCreds } = await useMultiFileAuthState(AUTH_FOLDER);
    const { version } = await fetchLatestBaileysVersion();

    const sock = makeWASocket({
        version,
        logger: pino({ level: 'silent' }),
        auth: state,
        printQRInTerminal: false,
        browser: ['ORCA Bot', 'Chrome', '1.0.0']
    });

    sock.ev.on('creds.update', saveCreds);

    // Pantau status koneksi & tangkap QR code
    sock.ev.on('connection.update', async (update) => {
        const { connection, lastDisconnect, qr } = update;

        if (qr) {
            latestQrDataUrl = await QRCode.toDataURL(qr);
            console.log(`QR Code baru siap! Buka ${BASE_URL}/qr untuk scan.`);
        }

        if (connection === 'close') {
            waConnected = false;
            const statusCode = lastDisconnect?.error?.output?.statusCode;
            const shouldReconnect = statusCode !== DisconnectReason.loggedOut;
            console.log(`Koneksi terputus (code: ${statusCode}). Reconnect: ${shouldReconnect}`);
            if (shouldReconnect) {
                setTimeout(connectToWhatsApp, 3000);
            }
        } else if (connection === 'open') {
            waConnected = true;
            latestQrDataUrl = null;
            console.log('ORCA Bot berhasil terhubung ke WhatsApp!');
        }
    });

    // Deteksi member baru masuk grup
    sock.ev.on('group-participants.update', async (event) => {
        console.log('DEBUG EVENT GRUP:', JSON.stringify(event));
        const { id: groupId, participants, action } = event;

        if (action !== 'add') return;
        if (TARGET_GROUPS.length > 0 && !TARGET_GROUPS.includes(groupId)) return;

        const isNewBatch = !pendingBatches.has(groupId);
        const sendAt = isNewBatch ? Date.now() + DELAY_MS : pendingBatches.get(groupId).sendAt;

        if (isNewBatch) {
            pendingBatches.set(groupId, {
                members: new Set(),
                sendAt
            });
        }

        const batch = pendingBatches.get(groupId);
        participants.forEach(p => {
            const jid = typeof p === 'string'
                ? p
                : (p?.phoneNumber || p?.id || '');
            if (typeof jid === 'string' && jid.includes('@')) {
                batch.members.add(jid);
            }
        });

        const sendTimeStr = new Date(sendAt).toLocaleTimeString('id-ID', {
            timeZone: 'Asia/Jakarta',
            hour12: false
        });

        if (!isNewBatch) {
            const remainingSec = Math.max(1, Math.round((sendAt - Date.now()) / 1000));
            console.log(
                `[WAITING] Member ditambahkan ke batch aktif (total: ${batch.members.size} member). Sisa waktu tunggu: ${remainingSec} detik (kirim tetap pukul ${sendTimeStr} WIB)...`
            );
            return;
        }

        const delayMinutes = (DELAY_MS / 60000).toFixed(1).replace(/\.0$/, '');
        console.log(
            `[WAITING] Mulai batch baru: ${batch.members.size} member di ${groupId}. Menunggu ${delayMinutes} menit (kirim pukul ${sendTimeStr} WIB)...`
        );

        setTimeout(async () => {
            const currentBatch = pendingBatches.get(groupId);
            pendingBatches.delete(groupId);

            if (!currentBatch) return;
            
            const jidList = Array.from(currentBatch.members).filter(j => typeof j === 'string');
            if (jidList.length === 0) return;

            const mentionsText = jidList
                .map(jid => `@${jid.split('@')[0]}`)
                .join(' ');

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
            const bannerPath = path.join(__dirname, 'welcome-banner.jpg');

            try {
                await sock.sendMessage(groupId, {
                    text: welcomeMessage,
                    mentions: jidList
                });

                if (fs.existsSync(bannerPath)) {
                    await sock.sendMessage(groupId, {
                        image: fs.readFileSync(bannerPath),
                        caption: bannerCaption,
                        mentions: jidList
                    });
                }
                console.log(`Welcome terkirim ke ${jidList.length} member di ${groupId}`);
            } catch (err) {
                console.error('Gagal mengirim pesan welcome:', err);
            }
        }, DELAY_MS);
    });
}

connectToWhatsApp();