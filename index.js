const TelegramBot = require("node-telegram-bot-api");
const axios = require("axios");

// ── CONFIG ────────────────────────────────────────────────────────────────────
const BOT_TOKEN     = process.env.BOT_TOKEN;
const GEMINI_API_KEY = process.env.GEMINI_API_KEY;

const bot = new TelegramBot(BOT_TOKEN, { polling: true });

// ── SESSION (প্রতি chat এর Scale Copy মনে রাখবে) ─────────────────────────────
const sessions = {};
// sessions[chatId] = { gross, tare, net }

console.log("🚀 ScaleMonitorbd Bot চালু হয়েছে...");

// ── /start ────────────────────────────────────────────────────────────────────
bot.onText(/\/start/, (msg) => {
  const chatId = msg.chat.id;
  bot.sendMessage(chatId,
    `👋 আমি *ScaleMonitorbd Bot*\n\n` +
    `দুইটা ছবি পাঠান:\n` +
    `1️⃣ প্রথমে *Scale Copy* ছবি\n` +
    `2️⃣ তারপর *Monitor* ছবি\n\n` +
    `আমি Net Weight তুলনা করে জানাব ✅ বা ❌\n\n` +
    `📌 *Commands:*\n` +
    `/start — শুরু করুন\n` +
    `/reset — নতুনভাবে শুরু করুন\n` +
    `/status — কী লোড আছে দেখুন\n` +
    `/help — সাহায্য`,
    { parse_mode: "Markdown" }
  );
});

// ── /help ─────────────────────────────────────────────────────────────────────
bot.onText(/\/help/, (msg) => {
  bot.sendMessage(msg.chat.id,
    `📖 *ব্যবহারের নিয়ম:*\n\n` +
    `*ধাপ ১:* Scale Copy ছবি পাঠান\n` +
    `*ধাপ ২:* Monitor ছবি পাঠান\n` +
    `*ধাপ ৩:* রিজাল্ট পাবেন\n\n` +
    `✅ Difference ≤ 10 KG = MATCHED\n` +
    `❌ Difference > 10 KG = MISMATCH\n\n` +
    `⚠️ ছবি স্পষ্ট হতে হবে\n` +
    `ছবিতে GROSS, TARE, NET দেখা যেতে হবে`,
    { parse_mode: "Markdown" }
  );
});

// ── /reset ────────────────────────────────────────────────────────────────────
bot.onText(/\/reset/, (msg) => {
  const chatId = msg.chat.id;
  delete sessions[chatId];
  bot.sendMessage(chatId,
    `🔄 *Reset হয়েছে*\n\nএখন Scale Copy ছবি পাঠান।`,
    { parse_mode: "Markdown" }
  );
});

// ── /status ───────────────────────────────────────────────────────────────────
bot.onText(/\/status/, (msg) => {
  const chatId = msg.chat.id;
  if (sessions[chatId]) {
    bot.sendMessage(chatId,
      `📋 *Scale Copy লোড আছে:*\n\n` +
      `Gross : ${fmt(sessions[chatId].gross)}\n` +
      `Tare  : ${fmt(sessions[chatId].tare)}\n` +
      `Net   : ${fmt(sessions[chatId].net)}\n\n` +
      `এখন Monitor ছবি পাঠান 🖥️`,
      { parse_mode: "Markdown" }
    );
  } else {
    bot.sendMessage(chatId,
      `⚪ কোনো Scale Copy লোড নেই।\n\nScale Copy ছবি পাঠান।`,
      { parse_mode: "Markdown" }
    );
  }
});

// ── IMAGE HANDLER ─────────────────────────────────────────────────────────────
bot.on("photo", async (msg) => {
  const chatId  = msg.chat.id;
  const caption = (msg.caption || "").trim().toLowerCase();

  // সবচেয়ে বড় ছবি নাও
  const photo   = msg.photo[msg.photo.length - 1];
  const fileId  = photo.file_id;

  // type বোঝো caption থেকে
  let imgType = null;
  if (caption.includes("scale") || caption.includes("স্কেল") || caption.includes("copy")) {
    imgType = "scale";
  }
  if (caption.includes("monitor") || caption.includes("মনিটর")) {
    imgType = "monitor";
  }

  // caption না থাকলে session দেখে auto detect
  if (!imgType) {
    imgType = sessions[chatId] ? "monitor" : "scale";
  }

  const typeLabel = imgType === "scale" ? "📋 Scale Copy" : "🖥️ Monitor";

  // processing বার্তা
  const processingMsg = await bot.sendMessage(chatId,
    `🔍 *${typeLabel} ছবি পড়ছি...*`,
    { parse_mode: "Markdown" }
  );

  try {
    // Telegram থেকে ছবি ডাউনলোড করো
    const fileUrl = await getFileUrl(fileId);
    const base64  = await downloadImageAsBase64(fileUrl);

    // Gemini দিয়ে OCR করো
    const weights = await ocrWithGemini(base64);

    // processing বার্তা মুছে দাও
    bot.deleteMessage(chatId, processingMsg.message_id).catch(() => {});

    if (weights.net == null) {
      bot.sendMessage(chatId,
        `⚠️ *Net Weight খুঁজে পাইনি*\n\n` +
        `ছবিতে GROSS, TARE, NET স্পষ্ট দেখা যাচ্ছে কিনা নিশ্চিত করুন এবং আবার পাঠান।`,
        { parse_mode: "Markdown" }
      );
      return;
    }

    if (imgType === "scale") {
      // Scale Copy সেভ করো
      sessions[chatId] = weights;

      bot.sendMessage(chatId,
        `📋 *Scale Copy পড়া হয়েছে*\n` +
        `━━━━━━━━━━━━━━\n` +
        `Gross : ${fmt(weights.gross)}\n` +
        `Tare  : ${fmt(weights.tare)}\n` +
        `Net   : *${fmt(weights.net)}*\n` +
        `━━━━━━━━━━━━━━\n` +
        `✅ এখন *Monitor* ছবি পাঠান 🖥️`,
        { parse_mode: "Markdown" }
      );

    } else {
      // Monitor — তুলনা করো
      if (!sessions[chatId]) {
        bot.sendMessage(chatId,
          `⚠️ আগে *Scale Copy* ছবি পাঠান, তারপর Monitor ছবি।`,
          { parse_mode: "Markdown" }
        );
        return;
      }

      const scaleNet   = sessions[chatId].net;
      const monitorNet = weights.net;
      const diff       = Math.abs(scaleNet - monitorNet);
      const matched    = diff <= 10;

      // session ক্লিয়ার
      delete sessions[chatId];

      if (matched) {
        bot.sendMessage(chatId,
          `✅ *Weight Matched*\n` +
          `━━━━━━━━━━━━━━\n` +
          `Scale Net   : *${fmt(scaleNet)}*\n` +
          `Monitor Net : *${fmt(monitorNet)}*\n` +
          `Difference  : *${diff} KG*\n` +
          `━━━━━━━━━━━━━━\n` +
          `পার্থক্য ১০ KG বা কম ✅`,
          { parse_mode: "Markdown" }
        );
      } else {
        bot.sendMessage(chatId,
          `❌ *Weight Mismatch*\n` +
          `━━━━━━━━━━━━━━\n` +
          `Scale Net   : *${fmt(scaleNet)}*\n` +
          `Monitor Net : *${fmt(monitorNet)}*\n` +
          `Difference  : *${diff} KG*\n` +
          `━━━━━━━━━━━━━━\n` +
          `পার্থক্য ১০ KG এর বেশি ❌`,
          { parse_mode: "Markdown" }
        );
      }

      console.log(`📊 Scale:${scaleNet} | Monitor:${monitorNet} | Diff:${diff} | ${matched ? "MATCHED" : "MISMATCH"}`);
    }

  } catch (err) {
    bot.deleteMessage(chatId, processingMsg.message_id).catch(() => {});
    bot.sendMessage(chatId,
      `⚠️ *সমস্যা হয়েছে:* ${err.message}\n\nস্পষ্ট ছবি পাঠান।`,
      { parse_mode: "Markdown" }
    );
    console.error("Error:", err.message);
  }
});

// ── GEMINI OCR ────────────────────────────────────────────────────────────────
async function ocrWithGemini(base64) {
  const prompt = `You are an OCR engine for industrial weighbridge scale tickets and monitor screens.

Extract exactly three numbers:
1. Gross Weight (GROSS, BRUTTO, G)
2. Tare Weight  (TARE, T)
3. Net Weight   (NET, NETTO, N)

Rules:
- Numbers may use commas as thousand separators (e.g. 25,430)
- Strip all units (KG, kg, t). Return plain numbers only.
- If a value is absent, use null.
- Reply ONLY with raw JSON. No markdown, no explanation.

Example: {"gross":30000,"tare":4570,"net":25430}`;

  const resp = await axios.post(
    `https://generativelanguage.googleapis.com/v1beta/models/gemini-1.5-flash:generateContent?key=${GEMINI_API_KEY}`,
    {
      contents: [{
        parts: [
          { inline_data: { mime_type: "image/jpeg", data: base64 } },
          { text: prompt }
        ]
      }]
    },
    { headers: { "Content-Type": "application/json" } }
  );

  const raw   = resp.data?.candidates?.[0]?.content?.parts?.[0]?.text || "";
  const clean = raw.replace(/```json|```/g, "").trim();
  try { return JSON.parse(clean); }
  catch(e) { throw new Error("ছবি থেকে ওজন পড়তে পারিনি"); }
}

// ── TELEGRAM FILE URL ─────────────────────────────────────────────────────────
async function getFileUrl(fileId) {
  const resp = await axios.get(
    `https://api.telegram.org/bot${BOT_TOKEN}/getFile?file_id=${fileId}`
  );
  const filePath = resp.data.result.file_path;
  return `https://api.telegram.org/file/bot${BOT_TOKEN}/${filePath}`;
}

// ── IMAGE DOWNLOAD ────────────────────────────────────────────────────────────
async function downloadImageAsBase64(url) {
  const resp = await axios.get(url, { responseType: "arraybuffer" });
  return Buffer.from(resp.data).toString("base64");
}

// ── FORMAT ────────────────────────────────────────────────────────────────────
function fmt(n) {
  return n != null ? Number(n).toLocaleString("en-US") + " KG" : "—";
}

// ── ERROR HANDLING ────────────────────────────────────────────────────────────
bot.on("polling_error", (err) => console.error("Polling error:", err.message));
