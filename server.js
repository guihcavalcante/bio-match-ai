import express from 'express';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { GoogleGenAI, ThinkingLevel, Type } from '@google/genai';
import {
    validateGeminiPrompt,
    validateBatchItems,
    buildBatchOfflinePrompt,
    parseRetryAfterSeconds,
    isAllowedOrigin,
    isRetryableHttpStatus,
} from './lib/game-logic.js';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);

const app = express();
const PORT = Number(process.env.PORT) || 3000;
const HOST = '0.0.0.0';
const GEMINI_MODEL_POOL = Object.freeze(['gemini-4-hydrogen', 'gemini-3.1-flash-lite']);
const MAX_PROMPT_CACHE = 300;
const MAX_SERVER_RETRIES = 2;

let cachedAiClient = null;
let cachedApiKey = null;
const serverPromptCache = new Map();

function getCachedPromptResponse(key) {
    if (!serverPromptCache.has(key)) return null;
    const value = serverPromptCache.get(key);
    serverPromptCache.delete(key);
    serverPromptCache.set(key, value);
    return value;
}

function setCachedPromptResponse(key, value) {
    if (serverPromptCache.has(key)) {
        serverPromptCache.delete(key);
    } else if (serverPromptCache.size >= MAX_PROMPT_CACHE) {
        const oldestKey = serverPromptCache.keys().next().value;
        if (oldestKey !== undefined) serverPromptCache.delete(oldestKey);
    }
    serverPromptCache.set(key, value);
}

function sleep(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

function getThinkingConfigForModel(model) {
    return model === 'gemini-3.1-flash-lite'
        ? { thinkingLevel: ThinkingLevel.MINIMAL }
        : { thinkingLevel: ThinkingLevel.LOW };
}

async function generateAcrossModelPool(ai, contents, extraConfig = {}) {
    let lastError = null;
    for (const model of GEMINI_MODEL_POOL) {
        for (let attempt = 1; attempt <= MAX_SERVER_RETRIES; attempt += 1) {
            try {
                const response = await ai.models.generateContent({
                    model,
                    contents,
                    config: {
                        thinkingConfig: getThinkingConfigForModel(model),
                        ...extraConfig,
                    },
                });
                const text = response.text?.trim() || '';
                if (text) {
                    return { text, model };
                }
                throw new Error('Resposta vazia do modelo.');
            } catch (error) {
                lastError = error;
                const status = Number(error?.status) || 0;
                // Auth / invalid request errors should fail immediately without switching models
                if (status === 400 || status === 403) {
                    throw error;
                }
                // On 429 rate-limit, immediately switch to the next free-tier model in the pool
                if (status === 429) {
                    break;
                }
                const isNetworkError = status === 0;
                const shouldRetrySameModel =
                    attempt < MAX_SERVER_RETRIES && (isNetworkError || isRetryableHttpStatus(status));
                if (shouldRetrySameModel) {
                    const delayMs = 450 * (2 ** (attempt - 1)) + Math.floor(Math.random() * 180);
                    await sleep(delayMs);
                    continue;
                }
                break;
            }
        }
    }
    throw lastError;
}

function sendGeminiErrorResponse(res, error) {
    const status = Number(error?.status) || 500;
    console.error('Erro na chamada Gemini API:', error?.message || error);

    if (status === 400 || status === 403) {
        return res.status(status).json({
            error: 'Falha de autenticação na API Gemini. Verifique sua chave em Settings > Secrets.',
            retryable: false,
        });
    }
    if (status === 429) {
        const retryAfterSeconds = parseRetryAfterSeconds(error?.message, 20);
        res.setHeader('Retry-After', String(retryAfterSeconds));
        return res.status(429).json({
            error: `Limite temporário de requisições da IA atingido. Aguardando ${retryAfterSeconds}s para tentar novamente.`,
            retryable: true,
            retryAfterSeconds,
        });
    }
    return res.status(502).json({
        error: 'Falha de conexão com o núcleo de IA. Tente novamente.',
        retryable: true,
    });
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
        return res.status(400).json({ error: validation.error, retryable: false });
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
        const { text, model } = await generateAcrossModelPool(ai, validation.prompt);
        setCachedPromptResponse(validation.prompt, text);
        return res.json({ text, cached: false, model });
    } catch (error) {
        return sendGeminiErrorResponse(res, error);
    }
});

const BATCH_RESPONSE_SCHEMA = {
    type: Type.ARRAY,
    items: {
        type: Type.OBJECT,
        properties: {
            id: { type: Type.STRING },
            oracleHint: { type: Type.STRING },
            explanation: { type: Type.STRING },
        },
        required: ['id', 'oracleHint', 'explanation'],
    },
};

app.post('/api/gemini/batch', async (req, res) => {
    const validation = validateBatchItems(req.body?.items);
    if (!validation.valid) {
        return res.status(400).json({ error: validation.error, retryable: false });
    }

    const ai = getGeminiClient();
    if (!ai) {
        return res.status(503).json({
            error: 'Serviço de IA indisponível: configure GEMINI_API_KEY em Settings > Secrets.',
            retryable: false,
        });
    }

    try {
        const prompt = buildBatchOfflinePrompt(validation.items);
        const { text, model } = await generateAcrossModelPool(ai, prompt, {
            responseMimeType: 'application/json',
            responseSchema: BATCH_RESPONSE_SCHEMA,
        });

        let parsed;
        try {
            parsed = JSON.parse(text);
        } catch {
            return res.status(502).json({
                error: 'A IA retornou um formato inesperado no lote. Tentando novamente...',
                retryable: true,
            });
        }

        if (!Array.isArray(parsed)) {
            return res.status(502).json({
                error: 'Resposta de lote inválida da IA. Tentando novamente...',
                retryable: true,
            });
        }

        const validIds = new Set(validation.items.map((item) => item.id));
        const results = parsed
            .filter((entry) => entry && typeof entry.id === 'string' && validIds.has(entry.id))
            .map((entry) => ({
                id: entry.id,
                oracleHint: typeof entry.oracleHint === 'string' ? entry.oracleHint.trim() : '',
                explanation: typeof entry.explanation === 'string' ? entry.explanation.trim() : '',
            }))
            .filter((entry) => entry.oracleHint || entry.explanation);

        if (results.length === 0) {
            return res.status(502).json({
                error: 'Nenhuma resposta aproveitável retornada neste lote.',
                retryable: true,
            });
        }

        return res.json({ results, model });
    } catch (error) {
        return sendGeminiErrorResponse(res, error);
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
