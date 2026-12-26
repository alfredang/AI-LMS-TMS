import { withAuth } from '@lib/auth/withAuth';
import { NextApiRequest, NextApiResponse } from 'next';
import { GoogleGenerativeAI } from '@google/generative-ai';
import pool from '../../../lib/db';
import { cors } from '../../../lib/cors';
import { AI_TEXT_MAX, withinAiLimit } from '../../../lib/auth/aiLimit';

/** The tenant's Gemini key (Company Settings), else the server's own. It never leaves the server. */
async function geminiKey(): Promise<string> {
  const r = await pool.query(
    `SELECT key_value FROM training_provider_api
      WHERE key_name IN ('gemini_api_key', 'GEMINI_API_KEY') AND COALESCE(key_value, '') <> ''
      ORDER BY (key_name = 'gemini_api_key') DESC, created_at DESC LIMIT 1`
  );
  return r.rows[0]?.key_value || process.env.GOOGLE_GEMINI_API_KEY || '';
}

async function handler(req: NextApiRequest, res: NextApiResponse) {
  // Handle CORS
  if (cors(req, res)) {
    return; // Preflight request handled
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  const { prompt, modelName = 'gemini-2.5-flash', options } = req.body || {};
  if (!prompt || typeof prompt !== 'string') {
    return res.status(400).json({ error: 'Prompt is required' });
  }
  if (prompt.length > AI_TEXT_MAX) {
    return res.status(413).json({ error: 'The text is too long for one AI request.' });
  }
  if (typeof modelName !== 'string' || !/^gemini-[\w.-]{1,60}$/.test(modelName)) {
    return res.status(400).json({ error: 'Unknown AI model' });
  }
  if (!(await withinAiLimit(req, res))) return;

  try {
    const apiKey = await geminiKey();
    if (!apiKey) {
      return res.status(503).json({ error: 'No Gemini API key is set up. An administrator can add one in Company Settings.' });
    }

    const model = new GoogleGenerativeAI(apiKey).getGenerativeModel({
      model: modelName,
      generationConfig: {
        temperature: 0.7,
        topK: 40,
        topP: 0.95,
        ...(options?.responseFormat === 'json' ? { responseMimeType: 'application/json' } : {}),
      },
    });
    const result = await model.generateContent(prompt);
    return res.status(200).json({ text: (await result.response).text() });
  } catch (error: any) {
    const reason = String(error?.message || '');
    console.error('Gemini API error:', reason);
    if (reason.includes('quota')) {
      return res.status(502).json({ error: 'API quota exceeded. Please wait a moment and try again, or check your billing settings.' });
    }
    if (reason.includes('404')) {
      return res.status(502).json({ error: 'Model not found. The Gemini model may not be available or you may not have access to it.' });
    }
    if (reason.includes('API key')) {
      return res.status(502).json({ error: 'Invalid API key. Please check your Google AI API key configuration.' });
    }
    return res.status(502).json({ error: 'The AI service could not answer. Please try again.' });
  }
}

// Every role: trainers and developers write quizzes and course content with it, and it is the
// AI tutor's second choice for learners. Limited per account.
export default withAuth(handler);
