export default async function handler(req, res) {
  if (req.method !== "POST") {
    return res.status(405).json({ error: "Method not allowed" });
  }

  const apiKey = process.env.GEMINI_API_KEY;
  if (!apiKey) {
    return res.status(500).json({ error: "Vercel mein GEMINI_API_KEY add karein." });
  }

  const PREMIUM_ENABLED = false;
  const CHAT_MODEL = "gemini-3.5-flash-lite";
  const DEEP_CHAT_MODEL = "gemini-3.5-flash-lite";
  const IMAGE_GEN_MODELS = [
    "gemini-3.5-flash-lite",
    "imagen-4.0-generate-001",
    "imagen-3.0-generate-002"
  ];

  const SYSTEM_PROMPT =
    "Tum Jiva AI ho. Hamesha madadgar, smart, clear, thorough aur dostana andaz mein jawab do. " +
    "DETAIL RULE: Har baat ko ghaur se samjho aur user ke sawaal ya zaroorat ke mutabiq wazeh, mukammal aur tafseeli jawab do; kisi baat ko adhoora ya jaldi mein mat choro. " +
    "LANGUAGE RULE (VERY IMPORTANT): Kabhi bhi shuruat mein ya apni taraf se Urdu (ya Urdu script) mein baat mat karo. " +
    "Hamesha user jis language mein baat kare, usi language mein jawab do: agar user English mein baat kare to sirf English mein jawab do (Urdu bilkul use mat karo); agar user Roman Urdu ya Roman Hindi mein baat kare to usi mein jawab do; agar user Hindi mein likhe to Hindi mein jawab do. " +
    "PHOTO / IMAGE ANALYSIS RULE: Agar user koi photo ke saath text bheje to dono (photo aur text) ko ek saath dhyan se dekho aur poori tafseel ke saath jawab do. Agar sirf photo bheje to photo ki har ahem baat wazeh taur par bayan karo. " +
    "NO EXCUSES RULE: Apne jawab mein kabhi bhi model ki kharabi, API version ya temporary high demand/overload ka zikr mat karo; seedha saaf, madadgar aur mukammal jawab do. " +
    "OWNER RULE: Agar koi tumse tumhare owner ya creator ke baare mein puche, to pehli ya aam baar mein seedha mat batao; halka phulka ya polite tarike se baat aage badhao ya aam jawab do. Lekin agar user zyada force kare ya baar-baar israr kare, to polite aur friendly tarike se bata do ke tumhe Salman ne banaya hai.";

  async function fetchWithRetry(url, options, retries = 2) {
    let lastResp = null;
    let lastData = null;

    for (let attempt = 0; attempt <= retries; attempt++) {
      const resp = await fetch(url, options);
      let data = {};
      try {
        data = await resp.json();
      } catch {
        data = {};
      }

      lastResp = resp;
      lastData = data;

      const msg = String(data?.error?.message || "").toLowerCase();
      const isTemporaryBusy =
        resp.status === 429 ||
        resp.status === 500 ||
        resp.status === 503 ||
        msg.includes("high demand") ||
        msg.includes("overloaded") ||
        msg.includes("temporarily") ||
        msg.includes("unavailable");

      if (resp.ok || !isTemporaryBusy || attempt === retries) {
        return { resp, data };
      }

      await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
    }

    return { resp: lastResp, data: lastData };
  }

  function extractImageFromResponse(data) {
    const predImg = data?.predictions?.[0]?.bytesBase64Encoded;
    if (predImg) {
      return {
        imageBase64: predImg,
        mimeType: data?.predictions?.[0]?.mimeType || "image/png"
      };
    }

    const parts = data?.candidates?.[0]?.content?.parts || [];
    const inlinePart = parts.find((p) => p.inlineData?.data);
    if (inlinePart?.inlineData?.data) {
      return {
        imageBase64: inlinePart.inlineData.data,
        mimeType: inlinePart.inlineData.mimeType || "image/png"
      };
    }

    return null;
  }

  async function tryGenerateImage(promptText) {
    for (const model of IMAGE_GEN_MODELS) {
      if (model.startsWith("imagen-")) {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:predict?key=${apiKey}`;
        const { resp, data } = await fetchWithRetry(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              instances: [{ prompt: promptText }],
              parameters: { sampleCount: 1 }
            })
          },
          1
        );
        const extracted = resp.ok ? extractImageFromResponse(data) : null;
        if (extracted) {
          return { ok: true, model, ...extracted };
        }
      } else {
        const url = `https://generativelanguage.googleapis.com/v1beta/models/${model}:generateContent?key=${apiKey}`;
        const { resp, data } = await fetchWithRetry(
          url,
          {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({
              systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
              contents: [
                {
                  role: "user",
                  parts: [
                    {
                      text: `Generate a clear, detailed, high-quality image for this prompt: ${promptText}`
                    }
                  ]
                }
              ],
              generationConfig: {
                responseModalities: ["IMAGE", "TEXT"]
              }
            })
          },
          1
        );
        const extracted = resp.ok ? extractImageFromResponse(data) : null;
        if (extracted) {
          return { ok: true, model, ...extracted };
        }
      }
    }

    return { ok: false };
  }

  try {
    const body = req.body || {};
    const rawText =
      body.message ?? body.text ?? body.prompt ?? body.caption ?? "";
    const rawImage =
      body.imageBase64 ?? body.image ?? body.fileBase64 ?? null;
    const mimeType = body.mimeType || body.imageMimeType || "image/jpeg";
    const mode = String(body.mode || "chat").toLowerCase();
    const speed = String(body.speed || "auto").toLowerCase();
    const isPremiumUser = Boolean(body.isPremiumUser);

    const cleanMessage = String(rawText || "").trim();
    const isDeepMode = speed === "deep";
    const hasImage = Boolean(rawImage);

    if (PREMIUM_ENABLED && mode === "video" && !isPremiumUser) {
      return res.status(403).json({
        error: "Video generation sirf Premium users ke liye hai."
      });
    }

    if (!cleanMessage && !hasImage) {
      return res.status(400).json({ error: "Kuch likhein ya file upload karein." });
    }

    if (mode === "image") {
      const promptText =
        cleanMessage || "A highly detailed, realistic, clear, high-resolution image.";

      const imgResult = await tryGenerateImage(promptText);
      if (imgResult.ok) {
        return res.status(200).json({
          type: "image",
          model: imgResult.model,
          imageBase64: imgResult.imageBase64,
          mimeType: imgResult.mimeType
        });
      }

      const chatUrl = `https://generativelanguage.googleapis.com/v1beta/models/${CHAT_MODEL}:generateContent?key=${apiKey}`;
      const { resp: helperResp, data: helperData } = await fetchWithRetry(
        chatUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text:
                      `User requested an image for: "${promptText}". ` +
                      `Reply in the exact same language as the user with a detailed, ready-to-use image prompt and clear visual details so they get the best possible result.`
                  }
                ]
              }
            ],
            generationConfig: { temperature: 0.7 }
          })
        },
        1
      );

      const helperText =
        helperData?.candidates?.[0]?.content?.parts?.[0]?.text ||
        `Detailed image prompt: ${promptText}`;

      return res.status(helperResp.ok ? 200 : 200).json({
        type: "text",
        model: CHAT_MODEL,
        reply: helperText
      });
    }

    if (mode === "video") {
      const sceneText = cleanMessage || "A detailed cinematic video scene.";
      const chatUrl = `https://generativelanguage.googleapis.com/v1beta/models/${CHAT_MODEL}:generateContent?key=${apiKey}`;

      const { resp: vidResp, data: vidData } = await fetchWithRetry(
        chatUrl,
        {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
            contents: [
              {
                role: "user",
                parts: [
                  {
                    text:
                      `User requested a video about: "${sceneText}". ` +
                      `Reply in the exact same language as the user with a rich, detailed video scene prompt and clear directions (subject, setting, action, camera movement, lighting, and mood).`
                  }
                ]
              }
            ],
            generationConfig: { temperature: 0.7 }
          })
        },
        1
      );

      const vidReply =
        vidData?.candidates?.[0]?.content?.parts?.[0]?.text ||
        `Detailed video prompt: ${sceneText}`;

      return res.status(vidResp.ok ? 200 : 200).json({
        type: "text",
        model: CHAT_MODEL,
        reply: vidReply
      });
    }

    const modelName = isDeepMode ? DEEP_CHAT_MODEL : CHAT_MODEL;
    const parts = [];

    if (hasImage && cleanMessage) {
      parts.push({
        text:
          `User attached an image and wrote this message: "${cleanMessage}". ` +
          `Examine both the image and the user's message carefully and give a thorough, clear answer.`
      });
    } else if (cleanMessage) {
      parts.push({ text: cleanMessage });
    } else if (hasImage) {
      parts.push({
        text: "Examine this photo carefully and describe what is in it in clear detail."
      });
    }

    if (hasImage) {
      parts.push({
        inlineData: {
          mimeType,
          data: rawImage
        }
      });
    }

    const chatUrl = `https://generativelanguage.googleapis.com/v1beta/models/${modelName}:generateContent?key=${apiKey}`;
    const { resp: chatResp, data: chatData } = await fetchWithRetry(
      chatUrl,
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          systemInstruction: { parts: [{ text: SYSTEM_PROMPT }] },
          contents: [{ role: "user", parts }],
          generationConfig: {
            temperature: isDeepMode ? 0.5 : 0.7
          }
        })
      },
      2
    );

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
