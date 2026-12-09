// api/analyze-image.js
// Gemini Vision API for vehicle photo analysis

import { generateJSON, sendError } from './_lib/llm.js';

const PROMPT = `Analyze this vehicle photo and provide detailed information.

TASK: Identify the vehicle and extract all visible details.

RESPOND WITH THIS JSON FORMAT:
{
  "make": "manufacturer name",
  "model": "model name",
  "generation": "generation/series if identifiable",
  "year": "approximate year range",
  "bodyStyle": "sedan/hatchback/SUV/etc",
  "color": "exterior color",
  "estimatedMileage": "high/medium/low based on condition",
  "condition": "excellent/good/fair/poor",
  "visibleIssues": ["list any visible damage or issues"],
  "extractedInfo": "concise string: Make Model Year, BodyStyle, Color"
}

IMPORTANT:
- Be as specific as possible with make/model/generation
- Note any visible damage, rust, wear
- If you cannot identify the vehicle clearly, respond with:
{
  "error": "Cannot identify vehicle from image",
  "extractedInfo": ""
}

- Extract everything visible even if some details are uncertain`;

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { image, mimeType } = req.body;
    if (!image || typeof image !== 'string') {
      return res.status(400).json({ error: 'BAD_INPUT' });
    }
    const imageMime = ALLOWED_MIME.includes(mimeType) ? mimeType : 'image/jpeg';

    const { data, provider } = await generateJSON({
      prompt: PROMPT,
      image: image,
      imageMime,
      temperature: 0.2,
      maxTokens: 1024,
    });

    res.setHeader('X-AI-Provider', provider);

    if (data.error) {
      // Model could not read the input – not a technical failure
      return res.status(422).json({ error: 'UNREADABLE', extractedInfo: '' });
    }
    return res.status(200).json(data);
  } catch (error) {
    return sendError(res, error);
  }
}
