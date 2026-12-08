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

export function validateGeminiPrompt(prompt) {
    if (typeof prompt !== 'string') {
        return { valid: false, error: 'Prompt inválido.' };
    }
    const trimmed = prompt.trim();
    if (!trimmed) {
        return { valid: false, error: 'Prompt vazio.' };
    }
    if (trimmed.length > 4000) {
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
    QUESTION_TEXT_MAX: 500,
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




