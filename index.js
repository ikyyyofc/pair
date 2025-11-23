import express from "express";
import { makeWASocket, useMultiFileAuthState, delay, Browsers, fetchLatestWaWebVersion, makeCacheableSignalKeyStore, jidNormalizedUser, DisconnectReason } from "@whiskeysockets/baileys";
import pino from "pino";
import fs from "fs";
import { join } from "path";

const app = express();
const PORT = process.env.PORT || 3000;

app.use(express.static("public"));
app.use(express.json());

const removeSession = (id) => {
    const path = `./sessions/${id}`;
    if (fs.existsSync(path)) {
        fs.rmSync(path, { recursive: true, force: true });
        console.log(`🗑️ Session ${id} removed`);
    }
};

// Fungsi Utama dipisah biar bisa reconnect
const startSock = async (id, phone, res = null) => {
    const sessionDir = `./sessions/${id}`;
    
    try {
        const { state, saveCreds } = await useMultiFileAuthState(sessionDir);
        const { version } = await fetchLatestWaWebVersion();

        const sock = makeWASocket({
            auth: {
                creds: state.creds,
                keys: makeCacheableSignalKeyStore(state.keys, pino({ level: "fatal" }).child({ level: "fatal" })),
            },
            printQRInTerminal: false,
            logger: pino({ level: "fatal" }),
            browser: Browsers.macOS("Chrome"),
            version,
            keepAliveIntervalMs: 30000,
            syncFullHistory: false, // Tetap false biar enteng
            retryRequestDelayMs: 2000,
            connectTimeoutMs: 60000,
            generateHighQualityLinkPreview: true,
        });

        sock.ev.on("creds.update", saveCreds);

        sock.ev.on("connection.update", async (update) => {
            const { connection, lastDisconnect } = update;

            if (connection === "open") {
                console.log(`✅ Connected: ${id}`);
                await delay(2000);
                
                const userJid = jidNormalizedUser(sock.user.id);
                const credsPath = join(sessionDir, "creds.json");
                
                try {
                    const credsBuffer = fs.readFileSync(credsPath);
                    await sock.sendMessage(userJid, { 
                        document: credsBuffer, 
                        mimetype: "application/json", 
                        fileName: "creds.json",
                        caption: "🤖 Nih session lu brader. Amanin!"
                    });
                    
                    await sock.sendMessage(userJid, { text: "✅ Done! Session bakal dihapus dari server bentar lagi." });
                } catch (err) {
                    console.error("Gagal kirim file", err);
                }

                await delay(5000);
                try { await sock.logout(); } catch {}
                try { sock.end(); } catch {}
                removeSession(id);
            }

            if (connection === "close") {
                const reason = lastDisconnect?.error?.output?.statusCode;
                
                // INI FIX-NYA: Handle 515 (Restart Required)
                if (reason === DisconnectReason.restartRequired) {
                    console.log(`♻️ Restart Required (515) for ${id}, reconnecting...`);
                    startSock(id, phone, null); // Konek ulang, res null karena response udah dikirim (atau belum perlu)
                } else if (reason === DisconnectReason.timedOut) {
                    console.log(`♻️ TimedOut for ${id}, reconnecting...`);
                    startSock(id, phone, null);
                } else if (reason === 401 || reason === 403) {
                    console.log(`❌ Session invalid/logout: ${reason}`);
                    removeSession(id);
                } else {
                    // Default behavior buat error lain: coba reconnect aja
                    console.log(`⚠️ Unknown disconnect: ${reason}, reconnecting...`);
                    startSock(id, phone, null);
                }
            }
        });

        // Bagian Request Code (Hanya dijalankan sekali di awal request)
        if (res && !sock.authState.creds.registered) {
            await delay(3000); // Tunggu stabil dikit
            try {
                const code = await sock.requestPairingCode(phone);
                res.json({ status: true, code: code?.match(/.{1,4}/g)?.join("-") || code });
            } catch (e) {
                res.status(500).json({ error: "Gagal request code, coba lagi." });
                removeSession(id); // Hapus kalau gagal request code
            }
        }

    } catch (error) {
        console.error("Internal Error:", error);
        if (res) res.status(500).json({ error: "Internal Server Error" });
    }
};

app.get("/pair", async (req, res) => {
    const phone = req.query.phone;
    if (!phone) return res.status(400).json({ error: "No phone number provided" });

    const id = Math.random().toString(36).substring(2, 10);
    
    // Timeout global (5 menit) buat bersihin sampah kalau user kabur
    setTimeout(() => {
        removeSession(id);
    }, 5 * 60 * 1000);

    // Mulai proses
    startSock(id, phone, res);
});

app.listen(PORT, () => console.log(`🚀 Server running on port ${PORT}`));
