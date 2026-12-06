import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI } from '@google/genai';
import { validateGeminiPrompt, isAllowedOrigin } from './lib/game-logic.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const GEMINI_MODEL = 'gemini-4-hydrogen';

let cachedAiClient = null;
let cachedApiKey = null;

function getGeminiClient() {
    const apiKey = process.env.GEMINI_API_KEY?.trim();
    if (!apiKey) {
        return null;
    }
    if (!cachedAiClient || cachedApiKey !== apiKey) {
        cachedApiKey = apiKey;
        cachedAiClient = new GoogleGenAI({
            apiKey,
            httpOptions: {
                headers: {
                    'User-Agent': 'aistudio-build',
                },
            },
        });
    }
    return cachedAiClient;
}

app.use(express.json({ limit: '16kb' }));

app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    if (origin && isAllowedOrigin(origin, process.env.ALLOWED_ORIGINS)) {
        res.setHeader('Access-Control-Allow-Origin', origin);
        res.setHeader('Vary', 'Origin');
        res.setHeader('Access-Control-Allow-Methods', 'GET, POST, OPTIONS');
        res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
    }
    if (req.method === 'OPTIONS') {
        return res.status(204).end();
    }
    return next();
});

app.get('/api/health', (_req, res) => {
    res.json({ status: 'ok' });
});

app.post('/api/gemini', async (req, res) => {
    const validation = validateGeminiPrompt(req.body?.prompt);
    if (!validation.valid) {
        return res.status(400).json({ error: validation.error });
    }

    const ai = getGeminiClient();
    if (!ai) {
        return res.status(503).json({
            error: 'Serviço de IA indisponível: configure GEMINI_API_KEY em Settings > Secrets.',
        });
    }

    try {
        const response = await ai.models.generateContent({
            model: GEMINI_MODEL,
            contents: validation.prompt,
        });

        const text = response.text?.trim();
        if (!text) {
            return res.status(502).json({
                error: 'O Oráculo não conseguiu gerar uma resposta clara.',
            });
        }

        return res.json({ text });
    } catch (error) {
        const status = Number(error?.status) || 500;
        console.error('Erro na chamada Gemini API:', error?.message || error);

        if (status === 400 || status === 403) {
            return res.status(status).json({
                error: 'Falha de autenticação na API Gemini. Verifique sua chave em Settings > Secrets.',
            });
        }
        if (status === 429) {
            return res.status(429).json({
                error: 'Limite de requisições da IA atingido. Tente novamente em instantes.',
            });
        }
        return res.status(502).json({
            error: 'Falha de conexão com o núcleo de IA. Tente novamente.',
        });
    }
});

// Serve only explicit frontend files so server code and environment files are never exposed
const staticFiles = new Map([
    ['/', 'index.html'],
    ['/index.html', 'index.html'],
    ['/script.js', 'script.js'],
    ['/style.css', 'style.css'],
    ['/firebase-applet-config.json', 'firebase-applet-config.json'],
    ['/lib/game-logic.js', path.join('lib', 'game-logic.js')],
    ['/lib/firebase-client.js', path.join('lib', 'firebase-client.js')],
    [
        '/src/assets/images/biomatch_studio_cover_1796592377226.jpg',
        path.join('src', 'assets', 'images', 'biomatch_studio_cover_1796592377226.jpg'),
    ],
]);

for (const [route, relativePath] of staticFiles.entries()) {
    app.get(route, (_req, res) => {
        res.sendFile(path.join(__dirname, relativePath));
    });
}

app.listen(PORT, HOST, () => {
    console.log(`Bio-Match server running at http://${HOST}:${PORT}`);
});
