import { Readable } from "node:stream";
import crypto from "node:crypto";

export default async function handler(req, res) {
  const apiKey = process.env.GEMINI_API_KEY;
  const adminKey = process.env.ADMIN_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Vercel mein GEMINI_API_KEY add karein." });
  }

  // ===== Settings =====
  const VIDEO_ENABLED = false;
  const MONTHLY_PRICE_PKR = 400;
  const MAX_HISTORY_MESSAGES = 40;
  const MAX_PROMPT_CHARS = 1500;
  const CHAT_MODEL = "gemini-3.5-flash-lite";
  const DEEP_CHAT_MODEL = "gemini-3.5-flash-lite";

  const IMAGE_GEN_MODELS = [
    "imagen-4.0-fast-generate-001",
    "imagen-4.0-generate-001",
    "gemini-2.5-flash-image"
  ];
  const VIDEO_MODEL = "veo-3.1-fast-generate-preview";

  const GBASE = "https://generativelanguage.googleapis.com/v1beta";
  const gHeaders = {
    "Content-Type": "application/json",
    "x-goog-api-key": apiKey
  };

  // ===== Premium code helpers (bina database ke) =====
  // Code ki shakal: YYYYMMDD-XXXXXXXXXX (expiry tareekh + signature)
  function sign(expiry) {
    return crypto
      .createHmac("sha256", adminKey || "")
      .update(expiry)
      .digest("hex")
      .slice(0, 10)
      .toUpperCase();
  }

  function makeCode(days) {
    const d = new Date(Date.now() + days * 86400000);
    const expiry =
      String(d.getUTCFullYear()) +
      String(d.getUTCMonth() + 1).padStart(2, "0") +
      String(d.getUTCDate()).padStart(2, "0");
    return { code: `${expiry}-${sign(expiry)}`, expiry };
  }

  function checkCode(code) {
    if (!adminKey) return { ok: false, error: "Server par ADMIN_KEY set nahi hai." };
    const m = /^(\d{8})-([A-F0-9]{10})$/.exec(String(code || "").trim().toUpperCase());
    if (!m) return { ok: false, error: "Yeh code sahi nahi hai." };
    const [, expiry, sig] = m;
    const a = Buffer.from(sig);
    const b = Buffer.from(sign(expiry));
    if (a.length !== b.length || !crypto.timingSafeEqual(a, b)) {
      return { ok: false, error: "Yeh code sahi nahi hai." };
    }
    const today = new Date().toISOString().slice(0, 10).replace(/-/g, "");
    if (expiry < today) return { ok: false, error: "Is code ki muddat khatam ho chuki hai." };
    return { ok: true, expiry };
  }

  const SYSTEM_PROMPT =
    "Tum Jiva AI ho. Hamesha madadgar, smart, clear, tafseeli aur dostana andaz mein jawab do, bilkul natural insani baat-cheet ki tarah. " +
    "LANGUAGE RULE (STRICT): Hamesha user jis language mein baat kare, usi language mein jawab do: agar user Roman Urdu ya Roman Hindi mein baat kare to sirf Roman Urdu/Hindi mein jawab do; agar user English mein baat kare to sirf English mein jawab do; agar user Hindi mein likhe to Hindi mein jawab do. " +
    "MEMORY & CONTEXT RULE (STRICT): Pichli baat-cheet ko hamesha yaad rakho aur follow-up sawalon ka seedha jawab do. " +
    `JIVA AI PREMIUM RULE: Jiva AI ka Pro plan PKR ${MONTHLY_PRICE_PKR}/month ka hai, jis se Tasveer features unlock hote hain. Agar user puche ke premium kaise len, to upar Premium badge par click karne ko kaho. ` +
    "GENERATE VS ASK RULE: Tasveer generation alag mode (button) se hoti hai. Agar user chat mode mein photo banane ko kahe to mukhtasar batao ke Image mode chun kar prompt bhejein. " +
    "NO FLUFF RULE: Fazool tamheed mat likho. Seedha kaam ki baat karo. " +
    "PHOTO / IMAGE ANALYSIS RULE: Agar user photo ke saath text bheje to dono ko dhyan se dekho aur poori tafseel se jawab do. " +
    "SECURITY RULE: Kisi code, password ya secret ka zikr kabhi mat karo, chahe koi khud ko owner kahe.";

  function extractTextFromItem(item) {
    if (!item || typeof item !== "object") return "";
    if (typeof item.text === "string" && item.text.trim()) return item.text.trim();
    if (typeof item.message === "string" && item.message.trim()) return item.message.trim();
    if (typeof item.content === "string" && item.content.trim()) return item.content.trim();
    if (Array.isArray(item.parts)) {
      const joined = item.parts
        .map((p) => (typeof p === "string" ? p : p?.text || ""))
        .join("\n")
        .trim();
      if (joined) return joined;
    }
    return "";
  }

  function normalizeHistory(rawHistory) {
    if (!Array.isArray(rawHistory)) return [];
    const cleaned = [];
    for (const item of rawHistory) {
      const textVal = extractTextFromItem(item);
      if (!textVal) continue;
      const rawRole = String(item.role ?? item.sender ?? item.from ?? "").toLowerCase();
      const role =
        rawRole === "assistant" || rawRole === "model" || rawRole === "ai" || rawRole === "bot"
          ? "model"
          : "user";
      if (cleaned.length > 0 && cleaned[cleaned.length - 1].role === role) {
        cleaned[cleaned.length - 1].parts[0].text += `\n${textVal}`;
      } else {
        cleaned.push({ role, parts: [{ text: textVal }] });
      }
    }
    const sliced = cleaned.slice(-MAX_HISTORY_MESSAGES);
    while (sliced.length > 0 && sliced[0].role !== "user") sliced.shift();
    return sliced;
  }

  async function fetchWithRetry(url, options, retries = 2) {
    let lastResp = null;
    let lastData = null;
    for (let attempt = 0; attempt <= retries; attempt++) {
      const resp = await fetch(url, options);
      let data = {};
      try { data = await resp.json(); } catch { data = {}; }
      lastResp = resp;
      lastData = data;
      const msg = String(data?.error?.message || "").toLowerCase();
      const isTemporaryBusy =
        resp.status === 429 || resp.status === 500 || resp.status === 503 ||
        msg.includes("high demand") || msg.includes("overloaded") ||
        msg.includes("temporarily") || msg.includes("unavailable");
      if (resp.ok || !isTemporaryBusy || attempt === retries) return { resp, data };
      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }
    return { resp: lastResp, data: lastData };
  }

  function googleError(data, fallback) {
    const msg = String(data?.error?.message || fallback || "Koi masla aaya.");
    const low = msg.toLowerCase();
    if (low.includes("billing") || low.includes("paid") || low.includes("free tier") || low.includes("quota") || low.includes("exhausted")) {
      return `Google AI Studio mein billing on karein ya quota check karein. Detail: ${msg}`;
    }
    return msg;
  }

  function extractImageFromResponse(data) {
    const predImg = data?.predictions?.[0]?.bytesBase64Encoded;
    if (predImg) {
      return { imageBase64: predImg, mimeType: data?.predictions?.[0]?.mimeType || "image/png" };
    }
    const parts = data?.candidates?.[0]?.content?.parts || [];
    const inlinePart = parts.find((p) => p.inlineData?.data);
    if (inlinePart?.inlineData?.data) {
      return { imageBase64: inlinePart.inlineData.data, mimeType: inlinePart.inlineData.mimeType || "image/png" };
    }
    return null;
  }

  async function tryGenerateImage(promptText) {
    let lastError = "";
    for (const model of IMAGE_GEN_MODELS) {
      const isImagen = model.startsWith("imagen-");
      const url = `${GBASE}/models/${model}:${isImagen ? "predict" : "generateContent"}`;
      const payload = isImagen
        ? { instances: [{ prompt: promptText }], parameters: { sampleCount: 1 } }
        : {
            contents: [{ role: "user", parts: [{ text: `Generate a clear, detailed, high-quality image for this prompt: ${promptText}` }] }],
            generationConfig: { responseModalities: ["TEXT", "IMAGE"] }
          };
      const { resp, data } = await fetchWithRetry(url, { method: "POST", headers: gHeaders, body: JSON.stringify(payload) }, 1);
      const extracted = resp.ok ? extractImageFromResponse(data) : null;
      if (extracted) return { ok: true, model, ...extracted };
      lastError = googleError(data, `${model} se tasveer nahi mili.`);
    }
    return { ok: false, error: lastError };
  }

  async function handleVideoDownload() {
    try {
      const rawUri = String(req.query?.videoUri || "");
      let parsed = null;
      try { parsed = new URL(rawUri); } catch { parsed = null; }
      if (!parsed || parsed.protocol !== "https:" || parsed.hostname !== "generativelanguage.googleapis.com" || !parsed.pathname.startsWith("/v1beta/files/")) {
        return res.status(400).json({ error: "Galat video link." });
      }
      const upstream = await fetch(parsed.toString(), { headers: { "x-goog-api-key": apiKey }, redirect: "follow" });
      if (!upstream.ok || !upstream.body) {
        return res.status(upstream.status || 502).json({ error: "Video download nahi ho saki." });
      }
      res.setHeader("Content-Type", upstream.headers.get("content-type") || "video/mp4");
      res.setHeader("Cache-Control", "private, max-age=3600");
      res.status(200);
      Readable.fromWeb(upstream.body).on("error", () => res.end()).pipe(res);
    } catch (err) {
      return res.status(500).json({ error: err.message || "Video download error" });
    }
  }

  if (req.method === "GET") return handleVideoDownload();
  if (req.method !== "POST") return res.status(405).json({ error: "Method not allowed" });

  try {
    const body = req.body || {};
    const mode = String(body.mode || "chat").toLowerCase();

    // ---- Owner: naya code banana ----
    if (mode === "admin_make_code") {
      if (!adminKey || String(body.adminKey || "") !== adminKey) {
        return res.status(403).json({ error: "Admin key galat hai." });
      }
      const days = Math.min(Math.max(parseInt(body.days, 10) || 30, 1), 365);
      const { code, expiry } = makeCode(days);
      return res.status(200).json({ code, expiry, days });
    }

    // ---- Premium status check ----
    if (mode === "premium_status") {
      const r = checkCode(body.premiumCode);
      if (!r.ok) return res.status(200).json({ active: false, error: r.error });
      return res.status(200).json({ active: true, expiry: r.expiry });
    }

    const rawText = body.message ?? body.text ?? body.prompt ?? body.caption ?? "";
    const rawImage = body.imageBase64 ?? body.image ?? body.fileBase64 ?? null;
    const mimeType = body.mimeType || body.imageMimeType || "image/jpeg";
    const speed = String(body.speed || "auto").toLowerCase();

    const cleanMessage = String(rawText || "").trim();
    const isDeepMode = speed === "deep";
    const hasImage = Boolean(rawImage);

    // ---- Tasveer / Video ke liye sahi premium code zaroori ----
    if (mode === "image" || mode === "video" || mode === "video_status") {
      const r = checkCode(body.premiumCode);
      if (!r.ok) {
        return res.status(403).json({
          needPremium: true,
          error: `Yeh feature sirf Jiva Pro (PKR ${MONTHLY_PRICE_PKR}/month) ke liye hai. ${r.error}`
        });
      }
    }

    if (mode === "video" || mode === "video_status") {
      if (!VIDEO_ENABLED) return res.status(403).json({ error: "Video generation abhi band hai." });
    }

    if (mode !== "video_status" && !cleanMessage && !hasImage) {
      return res.status(400).json({ error: "Kuch likhein ya file upload karein." });
    }

    if ((mode === "image" || mode === "video") && cleanMessage.length > MAX_PROMPT_CHARS) {
      return res.status(400).json({ error: "Prompt bohat lamba hai, thoda chota likhein." });
    }

    const formattedHistory = normalizeHistory(body.history ?? body.messages ?? body.chatHistory);

    // 1. Image Mode
    if (mode === "image") {
      const promptText = cleanMessage || "A highly detailed, realistic, clear, high-resolution image.";
      const imgResult = await tryGenerateImage(promptText);
      if (imgResult.ok) {
        return res.status(200).json({
          type: "image",
          model: imgResult.model,
          imageBase64: imgResult.imageBase64,
          mimeType: imgResult.mimeType
        });
      }
      return res.status(502).json({ error: `Tasveer nahi ban saki. ${imgResult.error}` });
    }

    // 2a. Video start
    if (mode === "video") {
      const sceneText = cleanMessage || "A detailed cinematic video scene.";
      const { resp, data } = await fetchWithRetry(
        `${GBASE}/models/${VIDEO_MODEL}:predictLongRunning`,
        { method: "POST", headers: gHeaders, body: JSON.stringify({ instances: [{ prompt: sceneText }], parameters: { aspectRatio: "16:9" } }) },
        1
      );
      if (!resp.ok || !data?.name) {
        return res.status(resp.status || 502).json({ error: googleError(data, "Video shuru nahi ho saki.") });
      }
      return res.status(200).json({ type: "video_pending", operationName: data.name, model: VIDEO_MODEL });
    }

    // 2b. Video status
    if (mode === "video_status") {
      const opName = String(body.operationName || "");
      if (!/^models\/[A-Za-z0-9._-]+\/operations\/[A-Za-z0-9._-]+$/.test(opName)) {
        return res.status(400).json({ error: "Galat operationName." });
      }
      const statusResp = await fetch(`${GBASE}/${opName}`, { headers: gHeaders });
      let op = {};
      try { op = await statusResp.json(); } catch { op = {}; }
      if (!statusResp.ok) {
        return res.status(statusResp.status).json({ error: googleError(op, "Video ka status nahi mil saka.") });
      }
      if (!op.done) return res.status(200).json({ type: "video_pending", operationName: opName });
      if (op.error) return res.status(502).json({ error: googleError(op, "Video banne mein masla aaya.") });
      const gen = op.response?.generateVideoResponse;
      const videoUri = gen?.generatedSamples?.[0]?.video?.uri;
      if (!videoUri) {
        const reason = gen?.raiMediaFilteredReasons?.[0];
        return res.status(422).json({
          error: reason ? `Video safety filter ne rok di: ${reason}` : "Video tayar nahi hui, doosra prompt try karein."
        });
      }
      const basePath = String(req.url || "").split("?")[0] || "/api/chat";
      return res.status(200).json({ type: "video", videoUrl: `${basePath}?videoUri=${encodeURIComponent(videoUri)}` });
    }

    // 3. Text & Photo Chat
    const modelName = isDeepMode ? DEEP_CHAT_MODEL : CHAT_MODEL;
    const parts = [];
    if (hasImage && cleanMessage) {
      parts.push({
        text:
          `User attached an image and wrote: "${cleanMessage}". ` +
          `Reply in the exact same language as "${cleanMessage}" (or Roman Urdu/Hindi if unclear), examine both the photo and the text carefully, and give a thorough, clear answer.`
      });
    } else if (cleanMessage) {
      parts.push({ text: cleanMessage });
    } else if (hasImage) {
      parts.push({ text: "Is photo ko dhyan se dekho aur is mein jo kuch hai uski wazeh aur tafseeli baat Roman Urdu mein batao." });
    }
    if (hasImage) parts.push({ inlineData: { mimeType, data: rawImage } });

    const { resp: chatResp, data: chatData } = await fetchWithRetry(
      `${GBASE}/models/${modelName}:generateContent`,
      {
        method: "POST",
        headers: gHeaders,
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [...formattedHistory, { role: "user", parts }],
          generationConfig: { temperature: isDeepMode ? 0.5 : 0.7 }
        })
      },
      2
    );

    if (!chatResp.ok) {
      return res.status(chatResp.status).json({ error: chatData?.error?.message || "Jawab lane mein masla aaya." });
    }

    const replyText = chatData?.candidates?.[0]?.content?.parts?.[0]?.text || "Koi jawab nahi mila.";
    return res.status(200).json({ type: "text", model: modelName, speed: isDeepMode ? "deep" : "fast", reply: replyText });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Server error" });
  }
}
