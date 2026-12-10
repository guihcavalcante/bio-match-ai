export const SCORE_RULES = Object.freeze({
    CORRECT: 10,
    WRONG: -5,
    TIMEOUT: -10,
    ORACLE: -3,
});

export function applyScoreDelta(currentScore, delta) {
    const base = Number.isFinite(currentScore) ? currentScore : 0;
    const change = Number.isFinite(delta) ? delta : 0;
    return Math.max(0, base + change);
}

export function getNextTeamIndex(currentTeamIdx, teamCount, explicitTeamIdx) {
    if (!Number.isInteger(teamCount) || teamCount <= 0) {
        return -1;
    }
    if (explicitTeamIdx !== undefined && explicitTeamIdx !== null) {
        const parsed = Number(explicitTeamIdx);
        if (Number.isInteger(parsed) && parsed >= 0 && parsed < teamCount) {
            return parsed;
        }
    }
    if (!Number.isInteger(currentTeamIdx) || currentTeamIdx < 0) {
        return 0;
    }
    return (currentTeamIdx + 1) % teamCount;
}

export function drawRandomQuestion(remainingQuestions, rng = Math.random) {
    if (!Array.isArray(remainingQuestions) || remainingQuestions.length === 0) {
        return { question: null, remaining: [] };
    }
    const nextRemaining = [...remainingQuestions];
    const randomValue = Math.min(Math.max(rng(), 0), 0.9999999999);
    const idx = Math.floor(randomValue * nextRemaining.length);
    const [question] = nextRemaining.splice(idx, 1);
    return { question, remaining: nextRemaining };
}

export function evaluateAnswer(question, chosenLetter) {
    if (!question || typeof question.correct !== 'string') {
        return { isCorrect: false, scoreDelta: 0 };
    }
    const isCorrect = chosenLetter === question.correct;
    return {
        isCorrect,
        scoreDelta: isCorrect ? SCORE_RULES.CORRECT : SCORE_RULES.WRONG,
    };
}

export function escapeHtml(value) {
    return String(value ?? '')
        .replace(/&/g, '&amp;')
        .replace(/</g, '&lt;')
        .replace(/>/g, '&gt;')
        .replace(/"/g, '&quot;')
        .replace(/'/g, '&#39;');
}

export const QUESTION_TYPES = Object.freeze({
    MULTIPLE: 'multiple',
    BOOLEAN: 'boolean',
});

export const MULTIPLE_OPTION_LETTERS = Object.freeze(['A', 'B', 'C', 'D', 'E', 'F']);
export const BOOLEAN_OPTION_KEYS = Object.freeze(['V', 'F']);
export const BOOLEAN_DEFAULT_OPTIONS = Object.freeze({ V: 'Verdadeiro', F: 'Falso' });

export function getQuestionType(question) {
    if (question?.type === QUESTION_TYPES.BOOLEAN) return QUESTION_TYPES.BOOLEAN;
    const keys = Object.keys(question?.options || {});
    if (keys.length === 2 && keys.includes('V') && keys.includes('F')) {
        return QUESTION_TYPES.BOOLEAN;
    }
    return QUESTION_TYPES.MULTIPLE;
}

export function getQuestionOptionEntries(question) {
    const opts = question?.options || {};
    const type = getQuestionType(question);
    const orderedKeys = type === QUESTION_TYPES.BOOLEAN ? BOOLEAN_OPTION_KEYS : MULTIPLE_OPTION_LETTERS;
    return orderedKeys
        .filter((k) => typeof opts[k] === 'string' && opts[k].trim().length > 0)
        .map((k) => [k, opts[k]]);
}

export function buildOraclePrompt(question) {
    const entries = getQuestionOptionEntries(question);
    const isBoolean = getQuestionType(question) === QUESTION_TYPES.BOOLEAN;
    const optionsText = entries.map(([key, val]) => `${key}) ${val}`).join(' | ');
    const correctText = question.options?.[question.correct] ?? '';
    const formatNote = isBoolean
        ? 'Esta é uma afirmação de Verdadeiro (V) ou Falso (F).'
        : `As alternativas são: ${optionsText}.`;
    return `Aja como um professor inteligente. A pergunta do jogo é: "${question.text}". ${formatNote} A resposta certa é ${question.correct}. Dê uma dica curta e criativa para ajudar os alunos a deduzirem, MAS ATENÇÃO: É ESTRITAMENTE PROIBIDO revelar diretamente a resposta certa (${question.correct} - ${correctText}). Em vez disso, faça uma pergunta de raciocínio ou cite uma curiosidade paralela sobre o tema para eles chegarem lá sozinhos.`;
}

export function buildErrorExplanationPrompt(question, wrongLetter) {
    const correctText = question.options?.[question.correct] ?? '';
    const wrongText = question.options?.[wrongLetter] ?? '';
    return `Aja como um professor de biologia rigoroso mas encorajador. A pergunta era: "${question.text}". A resposta certa era ${question.correct} (${correctText}). Os alunos escolheram errado a opção ${wrongLetter} (${wrongText}). Explique em EXATAS DUAS FRASES curtas por que a escolha deles está errada e por que a resposta certa é a correta.`;
}

export function buildGeneralExplanationPrompt(question) {
    const entries = getQuestionOptionEntries(question);
    const isBoolean = getQuestionType(question) === QUESTION_TYPES.BOOLEAN;
    const correctText = question.options?.[question.correct] ?? '';
    const optionsSummary = entries.map(([key, val]) => `${key}) ${val}`).join(' | ');
    const formatNote = isBoolean
        ? 'Esta é uma afirmação de Verdadeiro (V) ou Falso (F).'
        : `As alternativas eram: ${optionsSummary}.`;
    return `Aja como um professor de biologia claro e encorajador. A pergunta era: "${question.text}". ${formatNote} A resposta certa é ${question.correct} (${correctText}). Explique em EXATAS DUAS FRASES curtas por que ${question.correct} é a resposta correta e qual é o principal conceito biológico envolvido para esclarecer quem errou.`;
}

export const OFFLINE_BATCH_SIZE = 6;

export function chunkArray(items = [], size = OFFLINE_BATCH_SIZE) {
    const list = Array.isArray(items) ? items : [];
    const step = Number.isInteger(size) && size > 0 ? size : OFFLINE_BATCH_SIZE;
    const chunks = [];
    for (let i = 0; i < list.length; i += step) {
        chunks.push(list.slice(i, i + step));
    }
    return chunks;
}

export function validateBatchItems(rawItems) {
    if (!Array.isArray(rawItems) || rawItems.length === 0) {
        return { valid: false, error: 'Lista de questões vazia.' };
    }
    if (rawItems.length > OFFLINE_BATCH_SIZE) {
        return { valid: false, error: `Envie no máximo ${OFFLINE_BATCH_SIZE} questões por lote.` };
    }

    const normalized = [];
    for (let i = 0; i < rawItems.length; i += 1) {
        const item = rawItems[i];
        const id = String(item?.id ?? `item_${i}`).trim().slice(0, 80);
        const check = validateQuestionInput(item);
        if (!id || !check.valid) {
            return { valid: false, error: `Questão inválida no lote (${id || i + 1}).` };
        }
        normalized.push({ id, ...check.question });
    }
    return { valid: true, items: normalized };
}

export function buildBatchOfflinePrompt(items = []) {
    const formatted = items
        .map((item, idx) => {
            const entries = getQuestionOptionEntries(item);
            const isBoolean = getQuestionType(item) === QUESTION_TYPES.BOOLEAN;
            const correctText = item.options?.[item.correct] ?? '';
            const optsLine = isBoolean
                ? 'Formato: Verdadeiro (V) ou Falso (F).'
                : `Alternativas: ${entries.map(([k, v]) => `${k}) ${v}`).join(' | ')}`;
            return `[Questão ${idx + 1} | id="${item.id}"]\nEnunciado: ${item.text}\n${optsLine}\nGabarito: ${item.correct} (${correctText})`;
        })
        .join('\n\n');

    return `Aja como um professor de biologia criativo, rigoroso e encorajador. Para CADA questão listada abaixo, produza em português do Brasil:
1) "oracleHint": uma dica curta e criativa para ajudar os alunos a deduzirem a resposta, ESTRITAMENTE PROIBIDO revelar ou mencionar a letra ou o texto da resposta certa.
2) "explanation": uma explicação em EXATAS DUAS FRASES curtas dizendo por que o gabarito está correto e qual é o conceito biológico envolvido.

Retorne um array JSON com exatamente um objeto para cada "id" informado, preservando cada "id" exatamente como enviado.

${formatted}`;
}

export function parseRetryAfterSeconds(errorMessage, fallbackSeconds = 20) {
    const text = String(errorMessage ?? '');
    const match =
        text.match(/retry\s*(?:in|after)\s*(\d+(?:\.\d+)?)\s*s/i) ||
        text.match(/retryDelay["']?\s*[:=]\s*["']?(\d+(?:\.\d+)?)s/i);
    if (match) {
        const parsed = Math.ceil(Number(match[1]));
        if (Number.isFinite(parsed) && parsed > 0) {
            return Math.min(Math.max(parsed + 2, 5), 65);
        }
    }
    return Math.min(Math.max(Number(fallbackSeconds) || 20, 5), 65);
}

export function buildQuestionFingerprint(question) {
    const type = getQuestionType(question);
    const text = String(question?.text ?? '').trim().replace(/\s+/g, ' ').toLowerCase();
    const correct = String(question?.correct ?? '').trim().toUpperCase();
    const entries = getQuestionOptionEntries(question)
        .map(([k, v]) => `${k}:${String(v).trim().replace(/\s+/g, ' ').toLowerCase()}`)
        .join('|');
    const raw = `${type}|${correct}|${text}|${entries}`;
    // Fast deterministic FNV-1a 32-bit hash in base36 for compact localStorage keys
    let hash = 0x811c9dc5;
    for (let i = 0; i < raw.length; i += 1) {
        hash ^= raw.charCodeAt(i);
        hash = Math.imul(hash, 0x01000193);
    }
    return `q_${(hash >>> 0).toString(36)}_${raw.length.toString(36)}`;
}

export function getAiCacheKey(question, kind = 'oracle', wrongLetter = '') {
    const fp = buildQuestionFingerprint(question);
    if (kind === 'oracle') return `${fp}:oracle`;
    if (kind === 'explain_wrong' && wrongLetter) {
        return `${fp}:wrong:${String(wrongLetter).trim().toUpperCase()}`;
    }
    return `${fp}:explain`;
}

export function countCollectionOfflineAiCoverage(questions = [], cacheMap = {}) {
    const list = Array.isArray(questions) ? questions : [];
    const map = cacheMap && typeof cacheMap === 'object' ? cacheMap : {};
    let ready = 0;
    for (const q of list) {
        const oracleKey = getAiCacheKey(q, 'oracle');
        const explainKey = getAiCacheKey(q, 'explain_general');
        if (typeof map[oracleKey] === 'string' && map[oracleKey].trim() &&
            typeof map[explainKey] === 'string' && map[explainKey].trim()) {
            ready += 1;
        }
    }
    return { ready, total: list.length };
}

export function isRetryableHttpStatus(status) {
    const code = Number(status);
    return code === 408 || code === 429 || (code >= 500 && code <= 599);
}

export function classifyGeminiClientError(error) {
    if (error?.name === 'AbortError') {
        return {
            retryable: true,
            message: 'A resposta da IA demorou demais (conexão lenta). Tente novamente em instantes.',
        };
    }
    if (error?.code === 'NON_JSON_RESPONSE') {
        return {
            retryable: false,
            message: 'A rede interceptou a resposta da IA (possível portal de login ou bloqueio da rede escolar).',
        };
    }
    if (error?.code === 'EMPTY_RESPONSE') {
        return {
            retryable: false,
            message: 'O Oráculo não conseguiu gerar uma resposta clara. Tente novamente.',
        };
    }
    if (error?.status) {
        return {
            retryable: error.retryable !== false && isRetryableHttpStatus(error.status),
            message: error.message || `Erro ${error.status} ao consultar o Oráculo.`,
        };
    }
    if (error instanceof TypeError || error?.isNetwork) {
        return {
            retryable: true,
            message: 'Não foi possível alcançar o servidor de IA (sem internet ou bloqueio na rede). Use "Preparar IA offline" quando estiver em uma rede livre.',
        };
    }
    return {
        retryable: false,
        message: error?.message || 'Falha ao consultar a IA.',
    };
}

export function validateGeminiPrompt(prompt) {
    if (typeof prompt !== 'string') {
        return { valid: false, error: 'Prompt inválido.' };
    }
    const trimmed = prompt.trim();
    if (!trimmed) {
        return { valid: false, error: 'Prompt vazio.' };
    }
    if (trimmed.length > 50000) {
        return { valid: false, error: 'Prompt muito longo.' };
    }
    return { valid: true, prompt: trimmed };
}

export const DEFAULT_RENDER_API_URL = 'https://bio-match-ai.onrender.com';
export const DEFAULT_ALLOWED_ORIGINS = Object.freeze([
    'https://guihcavalcante.github.io',
    'https://bio-match-ai.onrender.com',
]);

export function resolveGeminiApiUrl(hostname, renderBaseUrl = DEFAULT_RENDER_API_URL) {
    const cleanHost = String(hostname || '').toLowerCase();
    if (cleanHost === 'guihcavalcante.github.io' || cleanHost.endsWith('.github.io')) {
        return `${renderBaseUrl.replace(/\/+$/, '')}/api/gemini`;
    }
    return '/api/gemini';
}

export function resolveHealthApiUrl(hostname, renderBaseUrl = DEFAULT_RENDER_API_URL) {
    const geminiUrl = resolveGeminiApiUrl(hostname, renderBaseUrl);
    return geminiUrl.replace(/\/api\/gemini$/, '/api/health');
}

export function resolveGeminiBatchApiUrl(hostname, renderBaseUrl = DEFAULT_RENDER_API_URL) {
    const geminiUrl = resolveGeminiApiUrl(hostname, renderBaseUrl);
    return geminiUrl.replace(/\/api\/gemini$/, '/api/gemini/batch');
}

export function isAllowedOrigin(origin, extraOriginsEnv = '') {
    if (!origin || typeof origin !== 'string') return false;
    const normalized = origin.trim().replace(/\/+$/, '');
    const extra = String(extraOriginsEnv || '')
        .split(',')
        .map((item) => item.trim().replace(/\/+$/, ''))
        .filter(Boolean);
    const allowed = new Set([...DEFAULT_ALLOWED_ORIGINS, ...extra]);
    return allowed.has(normalized);
}

export const BLUEPRINT_LIMITS = Object.freeze({
    COLLECTION_NAME_MAX: 80,
    QUESTION_TEXT_MAX: 50000,
    OPTION_MAX: 200,
    MIN_MULTIPLE_OPTIONS: 2,
    MAX_MULTIPLE_OPTIONS: 6,
    VALID_MULTIPLE_LETTERS: MULTIPLE_OPTION_LETTERS,
    VALID_BOOLEAN_KEYS: BOOLEAN_OPTION_KEYS,
    VALID_CORRECT: Object.freeze(['A', 'B', 'C', 'D', 'E', 'F', 'V']),
});

export function generateSafeDocId(prefix = 'doc') {
    const cleanPrefix = String(prefix).replace(/[^a-zA-Z0-9_-]/g, '').slice(0, 16) || 'doc';
    const timePart = Date.now().toString(36);
    const randPart = Math.random().toString(36).slice(2, 10);
    return `${cleanPrefix}_${timePart}_${randPart}`;
}

export function validateCollectionName(rawName) {
    const name = String(rawName ?? '').trim();
    if (!name) {
        return { valid: false, error: 'Digite um nome para a coleção.' };
    }
    if (name.length > BLUEPRINT_LIMITS.COLLECTION_NAME_MAX) {
        return {
            valid: false,
            error: `O nome da coleção deve ter no máximo ${BLUEPRINT_LIMITS.COLLECTION_NAME_MAX} caracteres.`,
        };
    }
    return { valid: true, name };
}

export function validateQuestionInput(input) {
    const text = String(input?.text ?? '').trim();
    const rawType = String(input?.type ?? QUESTION_TYPES.MULTIPLE).trim().toLowerCase();
    const type = rawType === QUESTION_TYPES.BOOLEAN ? QUESTION_TYPES.BOOLEAN : QUESTION_TYPES.MULTIPLE;
    const correct = String(input?.correct ?? '').trim().toUpperCase();

    if (!text) {
        return { valid: false, error: 'Preencha o enunciado da pergunta.' };
    }
    if (text.length > BLUEPRINT_LIMITS.QUESTION_TEXT_MAX) {
        return {
            valid: false,
            error: `A pergunta deve ter no máximo ${BLUEPRINT_LIMITS.QUESTION_TEXT_MAX} caracteres.`,
        };
    }

    if (type === QUESTION_TYPES.BOOLEAN) {
        if (!BOOLEAN_OPTION_KEYS.includes(correct)) {
            return { valid: false, error: 'Escolha Verdadeiro (V) ou Falso (F) como resposta correta.' };
        }
        return {
            valid: true,
            question: {
                type: QUESTION_TYPES.BOOLEAN,
                text,
                options: { ...BOOLEAN_DEFAULT_OPTIONS },
                correct,
            },
        };
    }

    // Multiple-choice: accept either optionsList (array of strings), options object, or legacy optA/optB/optC
    let rawOptionPairs = [];
    if (Array.isArray(input?.optionsList)) {
        if (input.optionsList.length > BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS) {
            return {
                valid: false,
                error: `Adicione no máximo ${BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS} alternativas.`,
            };
        }
        rawOptionPairs = input.optionsList.map((val, idx) => [
            MULTIPLE_OPTION_LETTERS[idx],
            String(val ?? '').trim(),
        ]);
    } else if (input?.options && typeof input.options === 'object') {
        const presentKeys = MULTIPLE_OPTION_LETTERS.filter((letter) =>
            Object.prototype.hasOwnProperty.call(input.options, letter),
        );
        rawOptionPairs = presentKeys.map((letter) => [letter, String(input.options[letter] ?? '').trim()]);
    } else {
        rawOptionPairs = [
            ['A', String(input?.optA ?? '').trim()],
            ['B', String(input?.optB ?? '').trim()],
            ['C', String(input?.optC ?? '').trim()],
        ];
    }

    if (rawOptionPairs.length < BLUEPRINT_LIMITS.MIN_MULTIPLE_OPTIONS) {
        return {
            valid: false,
            error: `Adicione pelo menos ${BLUEPRINT_LIMITS.MIN_MULTIPLE_OPTIONS} alternativas.`,
        };
    }
    if (rawOptionPairs.length > BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS) {
        return {
            valid: false,
            error: `Adicione no máximo ${BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS} alternativas.`,
        };
    }

    const options = {};
    for (const [letter, value] of rawOptionPairs) {
        if (!value) {
            return { valid: false, error: `Preencha todas as alternativas (falta a opção ${letter}).` };
        }
        if (value.length > BLUEPRINT_LIMITS.OPTION_MAX) {
            return {
                valid: false,
                error: `Cada alternativa deve ter no máximo ${BLUEPRINT_LIMITS.OPTION_MAX} caracteres.`,
            };
        }
        options[letter] = value;
    }

    if (!Object.prototype.hasOwnProperty.call(options, correct)) {
        return { valid: false, error: 'Selecione um gabarito válido entre as alternativas cadastradas.' };
    }

    return {
        valid: true,
        question: {
            type: QUESTION_TYPES.MULTIPLE,
            text,
            options,
            correct,
        },
    };
}

/**
 * Merges global portal collections (from Firestore) with local collections (from localStorage).
 * If a user adds local questions to a collection with the same name as a global collection,
 * both global and local questions are combined while preserving each question's scope badge.
 */
export function mergePortalAndLocalCollections(globalCollections = [], localCollectionsMap = {}) {
    const mergedByKey = new Map();

    for (const gCol of globalCollections) {
        const key = gCol.name;
        mergedByKey.set(key, {
            key,
            name: gCol.name,
            scope: 'global',
            globalId: gCol.id,
            questions: (gCol.questions || []).map((q) => ({
                ...q,
                scope: 'global',
                globalCollectionId: gCol.id,
            })),
        });
    }

    for (const [name, localQuestions] of Object.entries(localCollectionsMap || {})) {
        const normalizedLocal = (Array.isArray(localQuestions) ? localQuestions : []).map((q, localIndex) => ({
            ...q,
            scope: 'local',
            localCollectionName: name,
            localIndex,
        }));

        if (mergedByKey.has(name)) {
            const existing = mergedByKey.get(name);
            existing.questions = [...existing.questions, ...normalizedLocal];
        } else {
            mergedByKey.set(name, {
                key: name,
                name,
                scope: 'local',
                globalId: null,
                questions: normalizedLocal,
            });
        }
    }

    return Array.from(mergedByKey.values());
}

export const DEFAULT_SETTINGS = Object.freeze({
    theme: 'light',
    soundEnabled: true,
    roundDuration: 30,
    textScale: 'normal',
});

export const VALID_DURATIONS = Object.freeze([15, 30, 45, 60]);

export function normalizeSettings(raw = {}) {
    const theme = raw?.theme === 'dark' ? 'dark' : 'light';
    const soundEnabled = typeof raw?.soundEnabled === 'boolean' ? raw.soundEnabled : DEFAULT_SETTINGS.soundEnabled;
    const parsedDuration = Number(raw?.roundDuration);
    const roundDuration = VALID_DURATIONS.includes(parsedDuration) ? parsedDuration : DEFAULT_SETTINGS.roundDuration;
    const textScale = raw?.textScale === 'large' ? 'large' : 'normal';
    return { theme, soundEnabled, roundDuration, textScale };
}

export function computeMatchSummary(teams = []) {
    const standings = (Array.isArray(teams) ? teams : [])
        .map((team, originalIndex) => ({
            name: String(team?.name ?? ''),
            score: Number.isFinite(team?.score) ? team.score : 0,
            originalIndex,
        }))
        .sort((a, b) => b.score - a.score || a.originalIndex - b.originalIndex);

    if (standings.length === 0) {
        return { standings: [], topScore: 0, winners: [], isTie: false };
    }

    const topScore = standings[0].score;
    const winners = standings.filter((t) => t.score === topScore);
    const isTie = winners.length > 1;
    return { standings, topScore, winners, isTie };
}

export function buildOfflineBackupPayload(localCollections = {}, aiCache = {}) {
    const cleanCache = {};
    if (aiCache && typeof aiCache === 'object') {
        for (const [k, v] of Object.entries(aiCache)) {
            if (typeof k === 'string' && k.startsWith('q_') && typeof v === 'string' && v.trim()) {
                cleanCache[k] = v.trim();
            }
        }
    }
    return {
        format: 'biomatch-offline-v1',
        exportedAt: new Date().toISOString(),
        collections: localCollections && typeof localCollections === 'object' ? localCollections : {},
        aiCache: cleanCache,
    };
}

export function mergeOfflineBackupPayload(currentCollections = {}, currentAiCache = {}, payload = {}) {
    if (!payload || typeof payload !== 'object') {
        return { valid: false, error: 'Arquivo de backup inválido.' };
    }
    if (payload.format && payload.format !== 'biomatch-offline-v1') {
        return { valid: false, error: 'Formato de backup não suportado.' };
    }

    const nextCollections = {};
    for (const [name, list] of Object.entries(currentCollections || {})) {
        nextCollections[name] = Array.isArray(list) ? [...list] : [];
    }

    let importedQuestions = 0;
    let importedCollections = 0;

    if (payload.collections && typeof payload.collections === 'object') {
        for (const [rawName, rawList] of Object.entries(payload.collections)) {
            const nameCheck = validateCollectionName(rawName);
            if (!nameCheck.valid || !Array.isArray(rawList)) continue;
            const colName = nameCheck.name;
            if (!nextCollections[colName]) {
                nextCollections[colName] = [];
                importedCollections += 1;
            }
            const existingFps = new Set(nextCollections[colName].map((q) => buildQuestionFingerprint(q)));
            for (const item of rawList) {
                const validated = validateQuestionInput(item);
                if (!validated.valid) continue;
                const fp = buildQuestionFingerprint(validated.question);
                if (!existingFps.has(fp)) {
                    nextCollections[colName].push(validated.question);
                    existingFps.add(fp);
                    importedQuestions += 1;
                }
            }
        }
    }

    const nextAiCache = { ...(currentAiCache && typeof currentAiCache === 'object' ? currentAiCache : {}) };
    let importedCacheEntries = 0;
    if (payload.aiCache && typeof payload.aiCache === 'object') {
        for (const [key, value] of Object.entries(payload.aiCache)) {
            if (typeof key === 'string' && key.startsWith('q_') && key.length <= 80 &&
                typeof value === 'string' && value.trim() && value.length <= 2500) {
                nextAiCache[key] = value.trim();
                importedCacheEntries += 1;
            }
        }
    }

    return {
        valid: true,
        collections: nextCollections,
        aiCache: nextAiCache,
        stats: {
            importedCollections,
            importedQuestions,
            importedCacheEntries,
        },
    };
}





