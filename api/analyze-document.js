// api/analyze-document.js
// Gemini Vision API for Fahrzeugschein (registration document) OCR

import { generateJSON, sendError } from './_lib/llm.js';

const PROMPT = `This is a German vehicle registration document (Fahrzeugschein/Zulassungsbescheinigung Teil I).

CRITICAL: Extract ALL readable vehicle information. Be thorough!

Look for these specific fields and extract EVERYTHING visible:

ESSENTIAL FIELDS:
- Field 2 or D.1: Manufacturer (Hersteller) - usually top right, e.g. "VOLKSWAGEN, VW"
- Field 2.2 or D.3: Commercial name (Handelsbezeichnung) - e.g. "GOLF", "PASSAT"
- Field B: First registration date (Erstzulassung) - format DD.MM.YYYY
- Field E: VIN (Fahrzeug-Identifizierungsnummer) - 17 characters
- Field 5 or P.3: Fuel type (Kraftstoff/Art) - "Benzin", "Diesel", "Elektro"
- Field 7 or P.2: Power in kW - convert to PS (kW × 1.36)
- Field 8 or P.1: Engine displacement (Hubraum) in ccm
- Field 10 or J: Vehicle category (Fahrzeugklasse) - e.g. "M1"
- Field 2.1 or D: Type/Variant code - long alphanumeric code

ADDITIONAL DETAILS (extract if visible):
- Engine code (Motorcode) - usually 3-4 characters
- Transmission type (manual/automatic/DSG)
- Body style (Aufbau) - "Limousine", "Kombi", "Kombinlimousine"
- Emission class - "EURO5", "EURO6"
- Number of cylinders
- CO2 emissions

RESPOND WITH THIS JSON FORMAT:
{
  "make": "full manufacturer name",
  "model": "commercial model name",
  "variant": "type code or variant",
  "firstRegistration": "YYYY-MM-DD",
  "vin": "17-character VIN",
  "displacement": "number (in ccm)",
  "powerKW": "number (in kW)",
  "powerPS": "number (calculated from kW)",
  "fuelType": "Benzin/Diesel/Elektro/etc",
  "engineCode": "engine code if visible",
  "bodyStyle": "Limousine/Kombi/etc",
  "emissionClass": "EURO5/EURO6/etc",
  "transmission": "manual/automatic/DSG if visible",
  "extractedInfo": "VW Golf 7 1.8 TSI, Benzin, 160 PS, 2013" (comprehensive formatted string)
}

IMPORTANT INSTRUCTIONS:
1. READ CAREFULLY - German registration documents have small text
2. Look at BOTH sides of the document if visible
3. Field numbers may be in format "2." or "D.1" - check both
4. Power: Convert kW to PS by multiplying by 1.36 (e.g., 116 kW = 158 PS)
5. The extractedInfo string should be comprehensive and include:
   - Make Model
   - Generation/variant if known
   - Engine size (from displacement)
   - Engine type code if visible
   - Fuel type
   - Power in PS
   - First registration year
   Example: "VW Golf 7 1.8 TSI, Benzin, 160 PS, 2013"

6. If the image is unclear or not a registration document, respond with:
{
  "error": "Document not readable or not a vehicle registration",
  "extractedInfo": ""
}

7. Extract EVERYTHING visible - even partial information is better than nothing!`;

const ALLOWED_MIME = ['image/jpeg', 'image/png', 'image/webp', 'image/gif'];

export default async function handler(req, res) {
  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  try {
    const { document, mimeType } = req.body;
    if (!document || typeof document !== 'string') {
      return res.status(400).json({ error: 'BAD_INPUT' });
    }
    const imageMime = ALLOWED_MIME.includes(mimeType) ? mimeType : 'image/jpeg';

    const { data, provider } = await generateJSON({
      prompt: PROMPT,
      image: document,
      imageMime,
      temperature: 0.1,
      maxTokens: 2048,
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
