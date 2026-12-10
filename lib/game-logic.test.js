import test from 'node:test';
import assert from 'node:assert/strict';
import {
    SCORE_RULES,
    QUESTION_TYPES,
    getQuestionType,
    getQuestionOptionEntries,
    applyScoreDelta,
    getNextTeamIndex,
    drawRandomQuestion,
    evaluateAnswer,
    escapeHtml,
    buildOraclePrompt,
    buildErrorExplanationPrompt,
    buildGeneralExplanationPrompt,
    OFFLINE_BATCH_SIZE,
    chunkArray,
    validateBatchItems,
    buildBatchOfflinePrompt,
    parseRetryAfterSeconds,
    buildQuestionFingerprint,
    getAiCacheKey,
    countCollectionOfflineAiCoverage,
    isRetryableHttpStatus,
    classifyGeminiClientError,
    validateGeminiPrompt,
    resolveGeminiApiUrl,
    resolveHealthApiUrl,
    resolveGeminiBatchApiUrl,
    isAllowedOrigin,
    generateSafeDocId,
    validateCollectionName,
    validateQuestionInput,
    mergePortalAndLocalCollections,
    DEFAULT_SETTINGS,
    normalizeSettings,
    computeMatchSummary,
    buildOfflineBackupPayload,
    mergeOfflineBackupPayload,
} from './game-logic.js';

test('applyScoreDelta increments and floors scores at zero', () => {
    assert.equal(applyScoreDelta(0, SCORE_RULES.CORRECT), 10);
    assert.equal(applyScoreDelta(10, SCORE_RULES.WRONG), 5);
    assert.equal(applyScoreDelta(2, SCORE_RULES.WRONG), 0);
    assert.equal(applyScoreDelta(5, SCORE_RULES.TIMEOUT), 0);
    assert.equal(applyScoreDelta(10, SCORE_RULES.ORACLE), 7);
});

test('getNextTeamIndex respects initial selection and wraps around', () => {
    assert.equal(getNextTeamIndex(-1, 2, 1), 1);
    assert.equal(getNextTeamIndex(0, 2), 1);
    assert.equal(getNextTeamIndex(1, 2), 0);
    assert.equal(getNextTeamIndex(0, 0), -1);
});

test('drawRandomQuestion draws deterministically without mutating source', () => {
    const pool = [{ text: 'Q1' }, { text: 'Q2' }, { text: 'Q3' }];
    const result = drawRandomQuestion(pool, () => 0.5);
    assert.deepEqual(result.question, { text: 'Q2' });
    assert.equal(result.remaining.length, 2);
    assert.equal(pool.length, 3);

    const empty = drawRandomQuestion([]);
    assert.equal(empty.question, null);
    assert.deepEqual(empty.remaining, []);
});

test('evaluateAnswer scores correct and wrong responses', () => {
    const q = { text: 'Teste', options: { A: 'Um', B: 'Dois', C: 'Três' }, correct: 'B' };
    assert.deepEqual(evaluateAnswer(q, 'B'), { isCorrect: true, scoreDelta: 10 });
    assert.deepEqual(evaluateAnswer(q, 'A'), { isCorrect: false, scoreDelta: -5 });
});

test('escapeHtml neutralizes special HTML characters', () => {
    assert.equal(escapeHtml('<script>"x" & \'y\'</script>'), '&lt;script&gt;&quot;x&quot; &amp; &#39;y&#39;&lt;/script&gt;');
});

test('prompt builders and prompt validator enforce constraints', () => {
    const q = { text: 'O que são soros?', options: { A: 'Gametas', B: 'Esporângios', C: 'Raízes', D: 'Flores' }, correct: 'B' };
    assert.match(buildOraclePrompt(q), /O que são soros\?/);
    assert.match(buildOraclePrompt(q), /D\) Flores/);
    assert.match(buildErrorExplanationPrompt(q, 'A'), /opção A \(Gametas\)/);

    const tf = { type: QUESTION_TYPES.BOOLEAN, text: 'Briófitas têm vasos condutores.', options: { V: 'Verdadeiro', F: 'Falso' }, correct: 'F' };
    assert.match(buildOraclePrompt(tf), /Verdadeiro \(V\) ou Falso \(F\)/);
    assert.match(buildErrorExplanationPrompt(tf, 'V'), /opção V \(Verdadeiro\)/);

    assert.equal(validateGeminiPrompt('   ').valid, false);
    assert.equal(validateGeminiPrompt('a'.repeat(5000)).valid, true);
    assert.equal(validateGeminiPrompt('a'.repeat(50001)).valid, false);
    assert.deepEqual(validateGeminiPrompt('  Pergunta  '), { valid: true, prompt: 'Pergunta' });
});

test('resolveGeminiApiUrl routes GitHub Pages to Render and keeps local relative', () => {
    assert.equal(resolveGeminiApiUrl('guihcavalcante.github.io'), 'https://bio-match-ai.onrender.com/api/gemini');
    assert.equal(resolveGeminiApiUrl('bio-match-ai.onrender.com'), '/api/gemini');
    assert.equal(resolveGeminiApiUrl('localhost'), '/api/gemini');
});

test('isAllowedOrigin permits GitHub Pages, Render, and configured extras only', () => {
    assert.equal(isAllowedOrigin('https://guihcavalcante.github.io'), true);
    assert.equal(isAllowedOrigin('https://bio-match-ai.onrender.com'), true);
    assert.equal(isAllowedOrigin('https://evil.example.com'), false);
    assert.equal(isAllowedOrigin('https://custom.example.com', 'https://custom.example.com'), true);
});

test('generateSafeDocId and blueprint validators enforce strict rules bounds', () => {
    const id = generateSafeDocId('col');
    assert.match(id, /^[a-zA-Z0-9_-]{1,128}$/);

    assert.equal(validateCollectionName('   ').valid, false);
    assert.equal(validateCollectionName('a'.repeat(81)).valid, false);
    assert.deepEqual(validateCollectionName('  Genética  '), { valid: true, name: 'Genética' });

    assert.equal(
        validateQuestionInput({ text: 'a'.repeat(2000), optA: '1', optB: '2', optC: '3', correct: 'A' }).valid,
        true,
    );
    assert.equal(
        validateQuestionInput({ text: 'a'.repeat(50001), optA: '1', optB: '2', optC: '3', correct: 'A' }).valid,
        false,
    );
    assert.equal(
        validateQuestionInput({ text: 'Pergunta?', optA: '1', optB: '2', optC: '3', correct: 'D' }).valid,
        false,
    );
    assert.equal(
        validateQuestionInput({ text: 'Pergunta?', optA: '1', optB: '2', optC: '3', correct: 'B' }).valid,
        true,
    );

    const fiveOpt = validateQuestionInput({
        type: 'multiple',
        text: 'Quantos reinos?',
        optionsList: ['Um', 'Dois', 'Três', 'Quatro', 'Cinco'],
        correct: 'E',
    });
    assert.equal(fiveOpt.valid, true);
    assert.deepEqual(Object.keys(fiveOpt.question.options), ['A', 'B', 'C', 'D', 'E']);
    assert.equal(getQuestionType(fiveOpt.question), 'multiple');
    assert.equal(getQuestionOptionEntries(fiveOpt.question).length, 5);

    assert.equal(
        validateQuestionInput({ type: 'multiple', text: 'Poucas?', optionsList: ['Só uma'], correct: 'A' }).valid,
        false,
    );
    assert.equal(
        validateQuestionInput({ type: 'multiple', text: 'Muitas?', optionsList: ['1', '2', '3', '4', '5', '6', '7'], correct: 'A' }).valid,
        false,
    );

    const boolQ = validateQuestionInput({
        type: 'boolean',
        text: 'A fotossíntese ocorre nos cloroplastos.',
        correct: 'V',
    });
    assert.equal(boolQ.valid, true);
    assert.deepEqual(boolQ.question, {
        type: 'boolean',
        text: 'A fotossíntese ocorre nos cloroplastos.',
        options: { V: 'Verdadeiro', F: 'Falso' },
        correct: 'V',
    });
    assert.equal(getQuestionType(boolQ.question), 'boolean');
    assert.deepEqual(evaluateAnswer(boolQ.question, 'V'), { isCorrect: true, scoreDelta: 10 });
    assert.deepEqual(evaluateAnswer(boolQ.question, 'F'), { isCorrect: false, scoreDelta: -5 });
    assert.equal(validateQuestionInput({ type: 'boolean', text: 'Inválida?', correct: 'A' }).valid, false);
});

test('mergePortalAndLocalCollections combines global and local questions without overwriting', () => {
    const globalCols = [
        {
            id: 'col_1',
            name: 'Citologia',
            questions: [{ id: 'q_1', text: 'Global Q1', options: { A: 'a', B: 'b', C: 'c' }, correct: 'A' }],
        },
    ];
    const localMap = {
        Citologia: [{ text: 'Local Q2', options: { A: 'x', B: 'y', C: 'z' }, correct: 'B' }],
        'Minha Revisão': [{ text: 'Local Only', options: { A: '1', B: '2', C: '3' }, correct: 'C' }],
    };

    const merged = mergePortalAndLocalCollections(globalCols, localMap);
    assert.equal(merged.length, 2);

    const citologia = merged.find((c) => c.name === 'Citologia');
    assert.equal(citologia.scope, 'global');
    assert.equal(citologia.globalId, 'col_1');
    assert.equal(citologia.questions.length, 2);
    assert.equal(citologia.questions[0].scope, 'global');
    assert.equal(citologia.questions[1].scope, 'local');

    const localOnly = merged.find((c) => c.name === 'Minha Revisão');
    assert.equal(localOnly.scope, 'local');
    assert.equal(localOnly.globalId, null);
    assert.equal(localOnly.questions.length, 1);
});

test('normalizeSettings validates theme, audio, duration, and text scale with safe fallbacks', () => {
    assert.deepEqual(normalizeSettings(), DEFAULT_SETTINGS);
    assert.deepEqual(
        normalizeSettings({ theme: 'dark', soundEnabled: false, roundDuration: 45, textScale: 'large' }),
        { theme: 'dark', soundEnabled: false, roundDuration: 45, textScale: 'large' },
    );
    assert.deepEqual(
        normalizeSettings({ theme: 'neon', soundEnabled: 'yes', roundDuration: 999, textScale: 'huge' }),
        DEFAULT_SETTINGS,
    );
});

test('computeMatchSummary ranks teams, detects single winner and ties', () => {
    const solo = computeMatchSummary([
        { name: 'Equipe Alfa', score: 20 },
        { name: 'Equipe Beta', score: 35 },
    ]);
    assert.equal(solo.topScore, 35);
    assert.equal(solo.isTie, false);
    assert.equal(solo.winners[0].name, 'Equipe Beta');
    assert.equal(solo.standings[0].name, 'Equipe Beta');

    const tied = computeMatchSummary([
        { name: 'Equipe Alfa', score: 30 },
        { name: 'Equipe Beta', score: 30 },
        { name: 'Equipe Gama', score: 10 },
    ]);
    assert.equal(tied.isTie, true);
    assert.equal(tied.winners.length, 2);

    const empty = computeMatchSummary([]);
    assert.equal(empty.topScore, 0);
    assert.deepEqual(empty.standings, []);
});

test('offline AI cache helpers produce stable fingerprints and measure coverage', () => {
    const q1 = {
        type: 'multiple',
        text: '  O que são   soros? ',
        options: { A: 'Gametas', B: 'Esporângios', C: 'Raízes' },
        correct: 'B',
    };
    const q1Same = {
        text: 'o que são soros?',
        options: { A: 'Gametas', B: 'Esporângios', C: 'Raízes' },
        correct: 'B',
    };
    const q2 = {
        type: 'boolean',
        text: 'Briófitas têm vasos condutores.',
        options: { V: 'Verdadeiro', F: 'Falso' },
        correct: 'F',
    };

    assert.equal(buildQuestionFingerprint(q1), buildQuestionFingerprint(q1Same));
    assert.notEqual(buildQuestionFingerprint(q1), buildQuestionFingerprint(q2));
    assert.match(buildGeneralExplanationPrompt(q1), /resposta certa é B \(Esporângios\)/);
    assert.match(buildGeneralExplanationPrompt(q2), /Verdadeiro \(V\) ou Falso \(F\)/);

    const cache = {
        [getAiCacheKey(q1, 'oracle')]: 'Pense na face inferior da folha.',
        [getAiCacheKey(q1, 'explain_general')]: 'Soros reúnem esporângios responsáveis pelos esporos.',
        [getAiCacheKey(q2, 'oracle')]: 'Pense no porte pequeno dos musgos.',
    };
    assert.deepEqual(countCollectionOfflineAiCoverage([q1, q2], cache), { ready: 1, total: 2 });

    assert.equal(resolveHealthApiUrl('guihcavalcante.github.io'), 'https://bio-match-ai.onrender.com/api/health');
    assert.equal(resolveHealthApiUrl('localhost'), '/api/health');

    assert.equal(isRetryableHttpStatus(503), true);
    assert.equal(isRetryableHttpStatus(429), true);
    assert.equal(isRetryableHttpStatus(408), true);
    assert.equal(isRetryableHttpStatus(403), false);
    assert.equal(isRetryableHttpStatus(400), false);

    const abortErr = Object.assign(new Error('Aborted'), { name: 'AbortError' });
    assert.equal(classifyGeminiClientError(abortErr).retryable, true);
    assert.match(classifyGeminiClientError(abortErr).message, /demorou demais/);

    const http503NoRetry = Object.assign(new Error('Configure GEMINI_API_KEY'), { status: 503, retryable: false });
    assert.equal(classifyGeminiClientError(http503NoRetry).retryable, false);
    assert.equal(classifyGeminiClientError(http503NoRetry).message, 'Configure GEMINI_API_KEY');

    const http429 = Object.assign(new Error('Limite atingido'), { status: 429 });
    assert.equal(classifyGeminiClientError(http429).retryable, true);

    const emptyErr = Object.assign(new Error('Vazio'), { code: 'EMPTY_RESPONSE' });
    assert.equal(classifyGeminiClientError(emptyErr).retryable, false);

    const captiveErr = Object.assign(new Error('HTML'), { code: 'NON_JSON_RESPONSE' });
    assert.equal(classifyGeminiClientError(captiveErr).retryable, false);
    assert.match(classifyGeminiClientError(captiveErr).message, /portal de login|bloqueio/);

    const netErr = new TypeError('Failed to fetch');
    assert.equal(classifyGeminiClientError(netErr).retryable, true);
});

test('offline backup export and import safely merge collections and AI cache without duplicates', () => {
    const existingQ = {
        type: 'multiple',
        text: 'Fase dominante das Pteridófitas?',
        options: { A: 'Gametófito', B: 'Esporófito', C: 'Prótalo' },
        correct: 'B',
    };
    const newQ = {
        type: 'boolean',
        text: 'A mitose gera células geneticamente idênticas.',
        options: { V: 'Verdadeiro', F: 'Falso' },
        correct: 'V',
    };
    const cacheKey = getAiCacheKey(newQ, 'oracle');
    const payload = buildOfflineBackupPayload(
        {
            Pteridófitas: [existingQ],
            Citologia: [newQ, { text: '', options: {}, correct: 'Z' }],
        },
        {
            [cacheKey]: 'Pense na divisão ligada ao crescimento e regeneração.',
            invalidKey: 'should be ignored',
        },
    );

    assert.equal(payload.format, 'biomatch-offline-v1');
    assert.equal(Object.keys(payload.aiCache).length, 1);

    const merged = mergeOfflineBackupPayload({ Pteridófitas: [existingQ] }, {}, payload);
    assert.equal(merged.valid, true);
    assert.equal(merged.collections.Pteridófitas.length, 1);
    assert.equal(merged.collections.Citologia.length, 1);
    assert.equal(merged.aiCache[cacheKey], 'Pense na divisão ligada ao crescimento e regeneração.');
    assert.equal(merged.stats.importedCollections, 1);
    assert.equal(merged.stats.importedQuestions, 1);
    assert.equal(merged.stats.importedCacheEntries, 1);

    assert.equal(mergeOfflineBackupPayload({}, {}, { format: 'unknown-v9' }).valid, false);
});

test('offline batch helpers chunk 23 questions into 4 batches and parse 429 retry delays', () => {
    const twentyThree = Array.from({ length: 23 }, (_, i) => ({
        id: `q_${i}`,
        type: 'boolean',
        text: `Afirmação biológica número ${i + 1}.`,
        correct: i % 2 === 0 ? 'V' : 'F',
    }));
    const chunks = chunkArray(twentyThree, OFFLINE_BATCH_SIZE);
    assert.equal(chunks.length, 4);
    assert.deepEqual(chunks.map((c) => c.length), [6, 6, 6, 5]);

    const validated = validateBatchItems(chunks[0]);
    assert.equal(validated.valid, true);
    assert.equal(validated.items.length, 6);

    const prompt = buildBatchOfflinePrompt(validated.items);
    assert.match(prompt, /id="q_0"/);
    assert.match(prompt, /id="q_5"/);
    assert.match(prompt, /oracleHint/);
    assert.match(prompt, /explanation/);

    assert.equal(validateBatchItems([]).valid, false);
    assert.equal(validateBatchItems(twentyThree).valid, false);

    assert.equal(parseRetryAfterSeconds('Please retry in 18.2s.'), 21);
    assert.equal(parseRetryAfterSeconds('{"retryDelay":"30s"}'), 32);
    assert.equal(parseRetryAfterSeconds('Quota exceeded', 20), 20);
    assert.equal(parseRetryAfterSeconds('Please retry in 999s'), 65);

    assert.equal(
        resolveGeminiBatchApiUrl('guihcavalcante.github.io'),
        'https://bio-match-ai.onrender.com/api/gemini/batch',
    );
    assert.equal(resolveGeminiBatchApiUrl('localhost'), '/api/gemini/batch');
});



