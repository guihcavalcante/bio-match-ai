import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel } from '@google/genai';
import { validateGeminiPrompt, isAllowedOrigin, isRetryableHttpStatus } from './lib/game-logic.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const GEMINI_MODEL = 'gemini-4-hydrogen';
const MAX_PROMPT_CACHE = 250;
const MAX_SERVER_RETRIES = 2;

let cachedAiClient = null;
let cachedApiKey = null;
const serverPromptCache = new Map();

function getCachedPromptResponse(prompt) {
    if (!serverPromptCache.has(prompt)) return null;
    const value = serverPromptCache.get(prompt);
    serverPromptCache.delete(prompt);
    serverPromptCache.set(prompt, value);
    return value;
}

function setCachedPromptResponse(prompt, text) {
    if (serverPromptCache.has(prompt)) {
        serverPromptCache.delete(prompt);
    } else if (serverPromptCache.size >= MAX_PROMPT_CACHE) {
        const oldestKey = serverPromptCache.keys().next().value;
        if (oldestKey !== undefined) serverPromptCache.delete(oldestKey);
    }
    serverPromptCache.set(prompt, text);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function generateGeminiTextWithRetry(ai, prompt) {
    let lastError = null;
    for (let attempt = 1; attempt <= MAX_SERVER_RETRIES; attempt += 1) {
        try {
            const response = await ai.models.generateContent({
                model: GEMINI_MODEL,
                contents: prompt,
                config: {
                    thinkingConfig: {
                        thinkingLevel: ThinkingLevel.LOW,
                    },
                },
            });
            return response.text?.trim() || '';
        } catch (error) {
            lastError = error;
            const status = Number(error?.status) || 0;
            const isNetworkError = status === 0;
            const shouldRetry = attempt < MAX_SERVER_RETRIES && (isNetworkError || isRetryableHttpStatus(status));
            if (!shouldRetry) {
                throw error;
            }
            const delayMs = 450 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 180);
            await sleep(delayMs);
        }
    }
    throw lastError;
}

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

app.use(express.json({ limit: '128kb' }));

app.use('/api', (req, res, next) => {
    const origin = req.headers.origin;
    const host = req.headers.host;
    const isSameHostOrigin =
        Boolean(origin && host) && (origin === `https://${host}` || origin === `http://${host}`);
    if (origin && (isSameHostOrigin || isAllowedOrigin(origin, process.env.ALLOWED_ORIGINS))) {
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
    res.setHeader('Cache-Control', 'no-store');
    res.json({
        status: 'ok',
        aiConfigured: Boolean(process.env.GEMINI_API_KEY?.trim()),
    });
});

app.post('/api/gemini', async (req, res) => {
    const validation = validateGeminiPrompt(req.body?.prompt);
    if (!validation.valid) {
        return res.status(400).json({ error: validation.error });
    }

    const cached = getCachedPromptResponse(validation.prompt);
    if (cached) {
        return res.json({ text: cached, cached: true });
    }

    const ai = getGeminiClient();
    if (!ai) {
        return res.status(503).json({
            error: 'Serviço de IA indisponível: configure GEMINI_API_KEY em Settings > Secrets.',
            retryable: false,
        });
    }

    try {
        const text = await generateGeminiTextWithRetry(ai, validation.prompt);
        if (!text) {
            return res.status(502).json({
                error: 'O Oráculo não conseguiu gerar uma resposta clara.',
            });
        }

        setCachedPromptResponse(validation.prompt, text);
        return res.json({ text, cached: false });
    } catch (error) {
        const status = Number(error?.status) || 500;
        console.error('Erro na chamada Gemini API:', error?.message || error);

        if (status === 400 || status === 403) {
            return res.status(status).json({
                error: 'Falha de autenticação na API Gemini. Verifique sua chave em Settings > Secrets.',
                retryable: false,
            });
        }
        if (status === 429) {
            return res.status(429).json({
                error: 'Limite de requisições da IA atingido. Tente novamente em instantes.',
                retryable: true,
            });
        }
        return res.status(502).json({
            error: 'Falha de conexão com o núcleo de IA. Tente novamente.',
            retryable: true,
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
