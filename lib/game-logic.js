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

