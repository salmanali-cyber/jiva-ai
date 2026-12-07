export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Vercel mein GEMINI_API_KEY add karein." });
  }

  // =========================================================
  // ماڈلز، پریمیم، زبان اور پرامپٹ سیٹنگز
  // =========================================================
  const PREMIUM_ENABLED = false; // کل کو پریمیم فیچر/رول آن کرنا ہو تو true کر دیں
  const CHAT_MODEL = "gemini-3.5-flash-lite";
  const DEEP_CHAT_MODEL = "gemini-3.5-flash-lite";
  const IMAGE_MODEL = "gemini-3.5-flash-lite";
  const VIDEO_MODEL = "veo-2.0-generate-001";

  const SYSTEM_PROMPT =
    "Tum Jiva AI ho. Hamesha madadgar, smart, clear aur dostana andaz mein jawab do. " +
    "LANGUAGE RULE (VERY IMPORTANT): Kabhi bhi shuruat mein ya apni taraf se Urdu (ya Urdu script) mein baat mat karo. " +
    "Hamesha user jis language mein baat kare, usi language mein jawab do: agar user English mein baat kare to sirf English mein jawab do (Urdu bilkul use mat karo); agar user Roman Urdu ya Roman Hindi mein baat kare to usi mein jawab do; agar user Hindi mein likhe to Hindi mein jawab do. " +
    "PHOTO / IMAGE ANALYSIS RULE: Agar user koi photo bheje to usay dhyan se dekho aur user ki language mein clear jawab do. " +
    "OWNER RULE: Agar koi tumse tumhare owner ya creator ke baare mein puche, to pehli ya aam baar mein seedha mat batao; halka phulka ya polite tarike se baat aage badhao ya aam jawab do. Lekin agar user zyada force kare ya baar-baar israr kare, to polite aur friendly tarike se bata do ke tumhe Salman ne banaya hai.";

  try {
    const {
      message = "",
      mode = "chat",          // "chat" | "image" | "video"
      speed = "auto",         // "auto" | "fast" | "deep"
      imageBase64 = null,
      mimeType = "image/jpeg",
      isPremiumUser = false   // بعد میں پریمیم یوزر چیک کے لیے تیار فیلڈ
    } = req.body || {};

    const cleanMessage = String(message || "").trim();
    const normalizedSpeed = String(speed || "auto").toLowerCase();
    const isDeepMode = normalizedSpeed === "deep";
    const hasImage = Boolean(imageBase64);

    if (PREMIUM_ENABLED && mode === "video" && !isPremiumUser) {
      return res.status(403).json({
        error: "Video generation sirf Premium users ke liye hai."
      });
    }

    if (!cleanMessage && !hasImage) {
      return res.status(400).json({ error: "Kuch likhein ya file upload karein." });
    }

    // 1. Image Generation Mode (Tasveer)
    if (mode === "image") {
      const promptText =
        cleanMessage || "Create a clear, high quality, detailed image.";

      const imgUrl = `https://generativelanguage.googleapis.com/v1beta/models/${IMAGE_MODEL}:generateContent?key=${apiKey}`;
      const imgResp = await fetch(imgUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [
            {
              role: "user",
              parts: [
                {
                  text: `Generate an image for this prompt: ${promptText}`
                }
              ]
            }
          ],
          generationConfig: {
            responseModalities: ["IMAGE", "TEXT"]
          }
        })
      });

      const imgData = await imgResp.json();
      if (!imgResp.ok) {
        return res.status(imgResp.status).json({
          error: imgData?.error?.message || "Tasveer banane mein masla aaya."
        });
      }

      const candidateParts = imgData?.candidates?.[0]?.content?.parts || [];
      const inlinePart = candidateParts.find((p) => p.inlineData?.data);
      const generatedImg = inlinePart?.inlineData?.data;

      if (!generatedImg) {
        const textFallback =
          candidateParts.find((p) => p.text)?.text ||
          "Is API key ya model se tasveer generate nahi ho saki.";
        return res.status(500).json({ error: textFallback });
      }

      return res.status(200).json({
        type: "image",
        model: IMAGE_MODEL,
        imageBase64: generatedImg,
        mimeType: inlinePart?.inlineData?.mimeType || "image/png"
      });
    }

    // 2. Video Mode
    if (mode === "video") {
      const vidUrl = `https://generativelanguage.googleapis.com/v1beta/models/${VIDEO_MODEL}:predictLongRunning?key=${apiKey}`;
      const vidResp = await fetch(vidUrl, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          instances: [{ prompt: cleanMessage || "A smooth cinematic video scene" }],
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
        model: VIDEO_MODEL,
        operationName: vidData?.name || null,
        reply:
          "Video generate karne ki request shuru ho gayi hai. Mukammal video file hasil karne ke liye operation status check karna hoga."
      });
    }

    // 3. Text & Photo Chat Mode (Fast / Smart)
    const modelName = isDeepMode ? DEEP_CHAT_MODEL : CHAT_MODEL;
    const parts = [];

    if (cleanMessage) {
      parts.push({ text: cleanMessage });
    } else if (hasImage) {
      parts.push({ text: "Is photo mein kya hai? Wazeh aur madadgar jawab do." });
    }

    if (hasImage) {
      parts.push({
        inlineData: {
          mimeType: mimeType || "image/jpeg",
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
