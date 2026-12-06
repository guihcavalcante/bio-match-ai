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

export function buildOraclePrompt(question) {
    return `Aja como um professor inteligente. A pergunta do jogo é: "${question.text}". As alternativas são: A) ${question.options.A} | B) ${question.options.B} | C) ${question.options.C}. A resposta certa é a letra ${question.correct}. Dê uma dica curta e criativa para ajudar os alunos a deduzirem, MAS ATENÇÃO: É ESTRITAMENTE PROIBIDO usar as palavras ou o texto exato da alternativa correta (${question.options[question.correct]}). Em vez disso, faça uma pergunta de raciocínio ou cite uma curiosidade paralela sobre o tema para eles chegarem lá sozinhos.`;
}

export function buildErrorExplanationPrompt(question, wrongLetter) {
    return `Aja como um professor de biologia rigoroso mas encorajador. A pergunta era: "${question.text}". A resposta certa era ${question.correct} (${question.options[question.correct]}). Os alunos escolheram errado a letra ${wrongLetter} (${question.options[wrongLetter]}). Explique em EXATAS DUAS FRASES curtas por que a escolha deles está errada e por que a resposta certa é a correta.`;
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
    VALID_CORRECT: Object.freeze(['A', 'B', 'C']),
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
    const optA = String(input?.optA ?? input?.options?.A ?? '').trim();
    const optB = String(input?.optB ?? input?.options?.B ?? '').trim();
    const optC = String(input?.optC ?? input?.options?.C ?? '').trim();
    const correct = String(input?.correct ?? '').trim().toUpperCase();

    if (!text || !optA || !optB || !optC) {
        return { valid: false, error: 'Preencha a pergunta e todas as alternativas (A, B e C).' };
    }
    if (text.length > BLUEPRINT_LIMITS.QUESTION_TEXT_MAX) {
        return {
            valid: false,
            error: `A pergunta deve ter no máximo ${BLUEPRINT_LIMITS.QUESTION_TEXT_MAX} caracteres.`,
        };
    }
    if (
        optA.length > BLUEPRINT_LIMITS.OPTION_MAX ||
        optB.length > BLUEPRINT_LIMITS.OPTION_MAX ||
        optC.length > BLUEPRINT_LIMITS.OPTION_MAX
    ) {
        return {
            valid: false,
            error: `Cada alternativa deve ter no máximo ${BLUEPRINT_LIMITS.OPTION_MAX} caracteres.`,
        };
    }
    if (!BLUEPRINT_LIMITS.VALID_CORRECT.includes(correct)) {
        return { valid: false, error: 'Gabarito inválido. Escolha A, B ou C.' };
    }

    return {
        valid: true,
        question: {
            text,
            options: { A: optA, B: optB, C: optC },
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




