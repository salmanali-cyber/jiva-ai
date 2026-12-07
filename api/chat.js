export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Vercel mein GEMINI_API_KEY add karein." });
  }

  // =========================================================
  // پریمیم، زبان اور پرامپٹ سیٹنگز (بعد میں آسانی سے یہاں بدلیں)
  // =========================================================
  const PREMIUM_ENABLED = false; // کل کو پریمیم فیچر/رول آن کرنا ہو تو true کر دیں
  const DEFAULT_MODEL = "gemini-3.5-flash-lite";
  const DEEP_MODEL = "gemini-3.5-flash-lite";
  const SYSTEM_PROMPT =
    "Tum Jiva AI ho. Hamesha madadgar, smart, clear aur dostana andaz mein jawab do. " +
    "LANGUAGE RULE (VERY IMPORTANT): Kabhi bhi shuruat mein ya apni taraf se Urdu (ya Urdu script) mein baat mat karo. " +
    "Hamesha user jis language mein baat kare, usi language mein jawab do: agar user English mein baat kare to sirf English mein jawab do (Urdu bilkul use mat karo); agar user Roman Urdu ya Roman Hindi mein baat kare to usi mein jawab do; agar user Hindi mein likhe to Hindi mein jawab do.";

  try {
    const {
      message = "",
      mode = "chat",        // "chat" | "image" | "video"
      speed = "auto",       // "auto" | "fast" | "deep"
      imageBase64 = null,
      mimeType = "image/jpeg",
      isPremiumUser = false // بعد میں پریمیم یوزر چیک کے لیے تیار فیلڈ
    } = req.body || {};

    const normalizedSpeed = String(speed || "auto").toLowerCase();
    const isDeepMode = normalizedSpeed === "deep";

    if (PREMIUM_ENABLED && mode === "video" && !isPremiumUser) {
      return res.status(403).json({
        error: "Video generation sirf Premium users ke liye hai."
      });
    }

    if (!message.trim() && !imageBase64) {
      return res.status(400).json({ error: "Kuch likhein ya file upload karein." });
    }

    // 1. Image Mode
    if (mode === "image") {
      const imgUrl = `https://generativelanguage.googleapis.com/v1beta/models/imagen-3.0-generate-002:predict?key=${apiKey}`;
      const imgResp = await fetch(imgUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [{ prompt: message.trim() }],
          parameters: { sampleCount: 1 }
        })
      });

      const imgData = await imgResp.json();
      if (!imgResp.ok) {
        return res.status(imgResp.status).json({
          error: imgData?.error?.message || "Tasveer banane mein masla aaya."
        });
      }

      const generatedImg = imgData?.predictions?.[0]?.bytesBase64Encoded;
      if (!generatedImg) {
        return res.status(500).json({ error: "Tasveer ka data nahi mila." });
      }

      return res.status(200).json({ type: "image", imageBase64: generatedImg });
    }

    // 2. Video Mode
    if (mode === "video") {
      const vidUrl = `https://generativelanguage.googleapis.com/v1beta/models/veo-2.0-generate-001:predictLongRunning?key=${apiKey}`;
      const vidResp = await fetch(vidUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [{ prompt: message.trim() }],
          parameters: { aspectRatio: "16:9", durationSeconds: 5 }
        })
      });

      const vidData = await vidResp.json();
      if (!vidResp.ok) {
        return res.status(vidResp.status).json({
          error:
            vidData?.error?.message ||
            "Video generation is waqt active nahi hai ya API quota/access chahiye."
        });
      }

      return res.status(200).json({
        type: "video_started",
        operationName: vidData?.name || null,
        reply:
          "Video generate karne ki request shuru ho gayi hai. Mukammal video file hasil karne ke liye operation status check karna hoga."
      });
    }

    // 3. Text / Photo Chat Mode
    const modelName = isDeepMode ? DEEP_MODEL : DEFAULT_MODEL;
    const parts = [];

    if (message.trim()) {
      parts.push({ text: message.trim() });
    }
    if (imageBase64) {
      parts.push({
        inlineData: {
          mimeType,
          data: imageBase64
        }
      });
    }

    const chatUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
    const chatResp = await fetch(chatUrl, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
        contents: [{ role: "user", parts }],
        generationConfig: {
          temperature: isDeepMode ? 0.5 : 0.7
        }
      })
    });

    const chatData = await chatResp.json();
    if (!chatResp.ok) {
      return res.status(chatResp.status).json({
        error: chatData?.error?.message || "Jawab lane mein masla aaya."
      });
    }

    const replyText =
      chatData?.candidates?.[0]?.content?.parts?.[0]?.text || "Koi jawab nahi mila.";

    return res.status(200).json({
      type: "text",
      model: modelName,
      speed: isDeepMode ? "deep" : "fast",
      reply: replyText
    });
  } catch (err) {
    return res.status(500).json({ error: err.message || "Server error" });
  }
}
