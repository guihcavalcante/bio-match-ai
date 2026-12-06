import {
    SCORE_RULES,
    applyScoreDelta,
    getNextTeamIndex,
    drawRandomQuestion,
    evaluateAnswer,
    escapeHtml,
    buildOraclePrompt,
    buildErrorExplanationPrompt,
    resolveGeminiApiUrl,
} from './lib/game-logic.js';

// ==========================================
// 1. GERADOR DE ÁUDIO SINTÉTICO (Sem MP3)
// ==========================================
const AudioContextClass = window.AudioContext || window.webkitAudioContext;
let audioCtx;

function initAudio() {
    if (!AudioContextClass) return;
    if (!audioCtx) audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}

function playTone(freq, type, duration, vol = 0.1) {
    if (!audioCtx) return;
    const osc = audioCtx.createOscillator();
    const gain = audioCtx.createGain();
    osc.type = type;
    osc.frequency.setValueAtTime(freq, audioCtx.currentTime);
    gain.gain.setValueAtTime(vol, audioCtx.currentTime);
    gain.gain.exponentialRampToValueAtTime(0.001, audioCtx.currentTime + duration);
    osc.connect(gain);
    gain.connect(audioCtx.destination);
    osc.start();
    osc.stop(audioCtx.currentTime + duration);
}

function soundTick() { initAudio(); playTone(800, 'square', 0.05, 0.05); }
function soundSuccess() { initAudio(); playTone(523.25, 'sine', 0.1, 0.2); setTimeout(() => playTone(659.25, 'sine', 0.3, 0.2), 100); }
function soundError() { initAudio(); playTone(150, 'sawtooth', 0.4, 0.2); }
function soundMagic() { initAudio(); playTone(880, 'sine', 0.5, 0.1); setTimeout(() => playTone(1760, 'sine', 0.5, 0.1), 150); }

// ==========================================
// 2. SISTEMA CENTRAL E BANCO DE DADOS
// ==========================================
let gameData = { teams: [], collections: {}, selectedCollectionKey: null };
let activeGame = { isRunning: false, remainingQuestions: [], currentQuestion: null, revealed: false, currentTeamIdx: -1 };
let timerInterval = null;
let typingInterval = null;
let timeLeft = 30;

// Dados de Exemplo Base
const defaultCollections = {
    'Pteridófitas (Nova Unidade)': [
        { text: 'Qual é a fase dominante no ciclo de vida das Pteridófitas?', options: { A: 'Gametófito (haploide)', B: 'Esporófito (diploide)', C: 'Prótalo' }, correct: 'B' },
        { text: 'O que são os soros encontrados na face inferior das samambaias?', options: { A: 'Produtores de gametas', B: 'Agrupamento de esporângios', C: 'Nódulos de fixação' }, correct: 'B' },
        { text: 'Qual estrutura as Pteridófitas possuem que as Briófitas não têm?', options: { A: 'Vasos condutores de seiva', B: 'Sementes', C: 'Flores e frutos' }, correct: 'A' },
    ],
};

function createDefaultData() {
    return {
        teams: [
            { name: 'Equipe Alfa', score: 0 },
            { name: 'Equipe Beta', score: 0 },
        ],
        collections: structuredClone(defaultCollections),
        selectedCollectionKey: null,
    };
}

function initApp() {
    try {
        const stored = localStorage.getItem('biomatch_v4');
        if (stored) {
            const parsed = JSON.parse(stored);
            gameData = {
                teams: Array.isArray(parsed.teams) ? parsed.teams : createDefaultData().teams,
                collections: parsed.collections && typeof parsed.collections === 'object' ? parsed.collections : structuredClone(defaultCollections),
                selectedCollectionKey: parsed.selectedCollectionKey || null,
            };
        } else {
            gameData = createDefaultData();
        }
    } catch {
        gameData = createDefaultData();
    }

    saveToStorage();
    updateUI();

    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
        const firstCollection = Object.keys(gameData.collections)[0];
        if (firstCollection && gameData.teams.length > 0) {
            document.getElementById('game-collection-select').value = firstCollection;
            document.getElementById('game-active-team').value = '0';
            startGame();
        }
    }
}

function saveToStorage() {
    localStorage.setItem('biomatch_v4', JSON.stringify(gameData));
}

function showSetupError(message) {
    const el = document.getElementById('setup-error');
    if (!el) return;
    if (!message) {
        el.textContent = '';
        el.classList.add('hidden');
        return;
    }
    el.textContent = message;
    el.classList.remove('hidden');
}

function switchTab(tabId) {
    document.querySelectorAll('.tab-content').forEach((el) => el.classList.add('hidden'));
    const target = document.getElementById(tabId);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('.nav-btn').forEach((btn) => {
        const isActive = btn.dataset.tab === tabId;
        btn.classList.toggle('bg-emerald-600', isActive);
        btn.classList.toggle('text-white', isActive);
        btn.classList.toggle('shadow-md', isActive);
        btn.classList.toggle('bg-gray-800', !isActive);
        btn.classList.toggle('text-gray-300', !isActive);
    });
}

// ==========================================
// 3. ATUALIZAÇÕES DE INTERFACE (UI)
// ==========================================
function updateUI() {
    renderTeamsList();
    renderCollectionsList();
    renderGameSelects();
    renderScoreboard();
}

function renderTeamsList() {
    document.getElementById('teams-list').innerHTML = gameData.teams
        .map(
            (t, idx) =>
                `<li class="flex justify-between items-center py-2"><span>${escapeHtml(t.name)}</span><button onclick="removeTeam(${idx})" aria-label="Remover ${escapeHtml(t.name)}" class="text-xs text-red-400 bg-gray-800 px-2 py-1 rounded hover:bg-gray-700 transition-colors">Remover</button></li>`,
        )
        .join('');
}

function addTeam(e) {
    e.preventDefault();
    const input = document.getElementById('team-name-input');
    const name = input.value.trim();
    if (!name) return;
    gameData.teams.push({ name, score: 0 });
    input.value = '';
    saveToStorage();
    updateUI();
}

function removeTeam(idx) {
    gameData.teams.splice(idx, 1);
    saveToStorage();
    updateUI();
}

function renderCollectionsList() {
    const keys = Object.keys(gameData.collections);
    document.getElementById('collections-list').innerHTML = keys
        .map(
            (key, idx) =>
                `<div class="p-2 rounded bg-gray-800 hover:bg-gray-700 flex justify-between items-center text-sm mt-2 transition-colors"><button type="button" onclick="selectCollectionByIndex(${idx})" class="flex-1 text-left cursor-pointer">${escapeHtml(key)}</button><button type="button" onclick="deleteCollectionByIndex(${idx}, event)" aria-label="Excluir coleção ${escapeHtml(key)}" class="text-red-400 hover:text-red-300 ml-2">🗑️</button></div>`,
        )
        .join('');
}

function addCollection(e) {
    e.preventDefault();
    const input = document.getElementById('collection-name-input');
    const name = input.value.trim();
    if (!name) return;
    if (!gameData.collections[name]) {
        gameData.collections[name] = [];
    }
    input.value = '';
    saveToStorage();
    updateUI();
    selectCollection(name);
}

function selectCollectionByIndex(idx) {
    const key = Object.keys(gameData.collections)[idx];
    if (key !== undefined) selectCollection(key);
}

function deleteCollectionByIndex(idx, ev) {
    const key = Object.keys(gameData.collections)[idx];
    if (key !== undefined) deleteCollection(key, ev);
}

function deleteCollection(key, ev) {
    if (ev) ev.stopPropagation();
    delete gameData.collections[key];
    saveToStorage();
    updateUI();
    selectCollection(null);
}

function selectCollection(key) {
    gameData.selectedCollectionKey = key;
    document.getElementById('selected-collection-title').innerText = key || 'Nenhuma';
    if (key && gameData.collections[key]) {
        document.getElementById('form-add-question').classList.remove('hidden');
        renderQuestionsPool();
    } else {
        document.getElementById('form-add-question').classList.add('hidden');
        document.getElementById('questions-pool-list').innerHTML = '';
    }
}

function renderQuestionsPool() {
    if (!gameData.selectedCollectionKey || !gameData.collections[gameData.selectedCollectionKey]) return;
    document.getElementById('questions-pool-list').innerHTML = gameData.collections[gameData.selectedCollectionKey]
        .map(
            (q, i) =>
                `<div class="bg-gray-800 p-3 text-xs flex justify-between mt-1 rounded border border-gray-700"><span>${escapeHtml(q.text)}</span><button type="button" onclick="deleteQuestion(${i})" aria-label="Excluir questão ${i + 1}" class="text-red-400 font-bold ml-4 hover:text-red-300">X</button></div>`,
        )
        .join('');
}

function addQuestion(e) {
    e.preventDefault();
    if (!gameData.selectedCollectionKey) return;
    const text = document.getElementById('q-text').value.trim();
    const optA = document.getElementById('q-optA').value.trim();
    const optB = document.getElementById('q-optB').value.trim();
    const optC = document.getElementById('q-optC').value.trim();
    const correct = document.getElementById('q-correct').value;
    if (!text || !optA || !optB || !optC) return;

    gameData.collections[gameData.selectedCollectionKey].push({
        text,
        options: { A: optA, B: optB, C: optC },
        correct,
    });
    document.getElementById('q-text').value = '';
    document.getElementById('q-optA').value = '';
    document.getElementById('q-optB').value = '';
    document.getElementById('q-optC').value = '';
    saveToStorage();
    renderQuestionsPool();
}

function deleteQuestion(idx) {
    if (!gameData.selectedCollectionKey) return;
    gameData.collections[gameData.selectedCollectionKey].splice(idx, 1);
    saveToStorage();
    renderQuestionsPool();
}

function renderGameSelects() {
    const colSelect = document.getElementById('game-collection-select');
    const teamSelect = document.getElementById('game-active-team');
    const prevCol = colSelect.value;
    const prevTeam = teamSelect.value;

    colSelect.innerHTML =
        `<option value="">Selecione o Banco de Dados...</option>` +
        Object.keys(gameData.collections)
            .map((k) => `<option value="${escapeHtml(k)}">${escapeHtml(k)}</option>`)
            .join('');

    teamSelect.innerHTML =
        `<option value="">Selecione a Primeira Equipe...</option>` +
        gameData.teams.map((t, idx) => `<option value="${idx}">${escapeHtml(t.name)}</option>`).join('');

    if (prevCol && gameData.collections[prevCol]) colSelect.value = prevCol;
    if (prevTeam !== '' && gameData.teams[Number(prevTeam)]) teamSelect.value = prevTeam;
}

function renderScoreboard() {
    document.getElementById('game-scoreboard').innerHTML = gameData.teams
        .map((t, idx) => {
            const safeName = escapeHtml(t.name);
            return `
        <div class="bg-gray-800 p-3 rounded-xl flex justify-between items-center mt-2 border border-gray-700 shadow-md transition-all">
            <div>
                <span class="block font-bold">${safeName}</span>
                <span class="text-xl font-mono text-emerald-400">${t.score} pts</span>
            </div>
            <div class="flex flex-col gap-1 ml-2">
                <button onclick="updateManualScore(${idx}, 10)" aria-label="Adicionar 10 pontos para ${safeName}" class="bg-emerald-700 hover:bg-emerald-600 text-white px-3 py-1 rounded text-xs font-bold transition-colors shadow">+10</button>
                <button onclick="updateManualScore(${idx}, -10)" aria-label="Remover 10 pontos de ${safeName}" class="bg-red-800 hover:bg-red-700 text-white px-3 py-1 rounded text-xs font-bold transition-colors shadow">-10</button>
            </div>
        </div>`;
        })
        .join('');
}

function updateManualScore(teamIdx, amount) {
    if (!gameData.teams[teamIdx]) return;
    gameData.teams[teamIdx].score = applyScoreDelta(gameData.teams[teamIdx].score, amount);
    saveToStorage();
    renderScoreboard();
}

// ==========================================
// 4. LÓGICA DE JOGO E ARENA
// ==========================================
function startGame() {
    const key = document.getElementById('game-collection-select').value;
    const teamIdx = document.getElementById('game-active-team').value;

    if (!key || teamIdx === '') {
        showSetupError('Atenção: Selecione a coleção e a equipe inicial antes de começar!');
        return;
    }

    const questions = gameData.collections[key] || [];
    if (questions.length === 0) {
        showSetupError('A coleção selecionada não possui perguntas. Adicione questões no Banco de Dados.');
        return;
    }

    showSetupError('');
    initAudio();
    activeGame.isRunning = true;
    activeGame.remainingQuestions = [...questions];

    document.getElementById('game-setup-screen').classList.add('hidden');
    document.getElementById('game-arena-screen').classList.remove('hidden');

    drawQuestion(parseInt(teamIdx, 10));
}

function encerrarPartida() {
    clearInterval(timerInterval);
    clearInterval(typingInterval);
    activeGame.isRunning = false;
    activeGame.currentQuestion = null;
    document.getElementById('game-arena-screen').classList.add('hidden');
    document.getElementById('game-setup-screen').classList.remove('hidden');
}

function drawQuestion(teamIdx) {
    clearInterval(timerInterval);
    clearInterval(typingInterval);
    document.getElementById('ai-feedback-box').classList.add('hidden');

    if (activeGame.remainingQuestions.length === 0) {
        activeGame.currentQuestion = null;
        document.getElementById('game-question-text').innerText = 'Fim do Banco de Questões! 🏆';
        document.getElementById('game-options-container').innerHTML = '';
        document.getElementById('game-timer').innerText = '00';
        document.getElementById('game-questions-counter').innerText = 'Restam: 0';
        return;
    }

    activeGame.currentTeamIdx = getNextTeamIndex(activeGame.currentTeamIdx, gameData.teams.length, teamIdx);
    const activeTeam = gameData.teams[activeGame.currentTeamIdx];
    document.getElementById('game-current-team-display').innerText = activeTeam ? `Vez da: ${activeTeam.name}` : 'Equipe: ?';

    const drawn = drawRandomQuestion(activeGame.remainingQuestions);
    activeGame.currentQuestion = drawn.question;
    activeGame.remainingQuestions = drawn.remaining;
    activeGame.revealed = false;

    document.getElementById('game-questions-counter').innerText = `Restam: ${activeGame.remainingQuestions.length}`;
    document.getElementById('game-question-text').innerText = activeGame.currentQuestion.text;

    const opts = activeGame.currentQuestion.options;
    document.getElementById('game-options-container').innerHTML = Object.keys(opts)
        .map(
            (l) => `
        <button onclick="verificarResposta('${l}')" id="opt-btn-${l}" class="w-full text-left bg-gray-800 hover:bg-gray-700 border border-gray-700 p-4 rounded-xl text-base md:text-lg font-medium transition-all shadow-md">
            <span class="bg-gray-950 text-emerald-400 font-bold px-3 py-1 rounded mr-3 border border-gray-700">${escapeHtml(l)}</span>${escapeHtml(opts[l])}
        </button>
    `,
        )
        .join('');

    timeLeft = 30;
    updateTimerVisual();
}

function startCountdown() {
    if (activeGame.revealed || !activeGame.currentQuestion) return;
    clearInterval(timerInterval);
    timerInterval = setInterval(() => {
        timeLeft--;
        updateTimerVisual();
        if (timeLeft <= 5 && timeLeft > 0) soundTick();
        if (timeLeft <= 0) {
            clearInterval(timerInterval);
            document.getElementById('game-timer').innerText = '00';
            soundError();
            penalizarEquipe();
            revelarGabarito();
            document.getElementById('game-question-text').innerText = 'TEMPO ESGOTADO!';
        }
    }, 1000);
}

function updateTimerVisual() {
    const t = document.getElementById('game-timer');
    t.innerText = timeLeft.toString().padStart(2, '0');
    if (timeLeft <= 5) t.className = 'text-3xl font-mono font-black text-red-500 glow-red';
    else if (timeLeft <= 15) t.className = 'text-3xl font-mono font-black text-amber-500';
    else t.className = 'text-3xl font-mono font-black text-emerald-400';
}

// ==========================================
// 5. JULGAMENTO DE RESPOSTAS
// ==========================================
function verificarResposta(letraEscolhida) {
    if (activeGame.revealed || !activeGame.currentQuestion) return;
    clearInterval(timerInterval);
    activeGame.revealed = true;

    const q = activeGame.currentQuestion;
    const team = gameData.teams[activeGame.currentTeamIdx];
    const result = evaluateAnswer(q, letraEscolhida);

    if (team) {
        team.score = applyScoreDelta(team.score, result.scoreDelta);
    }

    if (result.isCorrect) {
        soundSuccess();
        document.getElementById(`opt-btn-${letraEscolhida}`).className =
            'w-full text-left bg-emerald-900 border-2 border-emerald-400 p-4 rounded-xl text-white font-bold transform scale-105 transition-all shadow-lg glow-green';
        revelarGabarito();
    } else {
        soundError();
        document.getElementById(`opt-btn-${letraEscolhida}`).className =
            'w-full text-left bg-red-950 border-2 border-red-500 p-4 rounded-xl text-white opacity-50';
        revelarGabarito();
        explicarErroComIA(letraEscolhida);
    }
    saveToStorage();
    renderScoreboard();
}

function penalizarEquipe() {
    activeGame.revealed = true;
    const team = gameData.teams[activeGame.currentTeamIdx];
    if (team) {
        team.score = applyScoreDelta(team.score, SCORE_RULES.TIMEOUT);
    }
    saveToStorage();
    renderScoreboard();
}

function revelarGabarito() {
    if (!activeGame.currentQuestion) return;
    Object.keys(activeGame.currentQuestion.options).forEach((l) => {
        if (l === activeGame.currentQuestion.correct) {
            const btn = document.getElementById(`opt-btn-${l}`);
            if (btn) btn.classList.add('ring-2', 'ring-emerald-400', 'bg-emerald-950');
        }
    });
}

// ==========================================
// 6. INTEGRAÇÃO COM GOOGLE GEMINI API (Server-Side)
// ==========================================
async function chamarGemini(prompt, elementId) {
    const box = document.getElementById('ai-feedback-box');
    const textBox = document.getElementById(elementId);

    clearInterval(typingInterval);
    box.classList.remove('hidden');
    textBox.innerText = 'Conectando ao núcleo neural do Gemini...';

    try {
        const apiUrl = resolveGeminiApiUrl(window.location.hostname);
        const response = await fetch(apiUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            body: JSON.stringify({ prompt }),
        });

        const data = await response.json().catch(() => ({}));

        if (!response.ok) {
            throw new Error(data.error || `Erro ${response.status} ao consultar o Oráculo.`);
        }

        if (data.text) {
            const textoIA = data.text;
            textBox.innerText = '';
            let i = 0;
            typingInterval = setInterval(() => {
                textBox.innerText += textoIA.charAt(i);
                i++;
                if (i >= textoIA.length) clearInterval(typingInterval);
            }, 30);
        } else {
            textBox.innerText = '⚠️ O Oráculo não conseguiu gerar uma resposta clara.';
        }
    } catch (error) {
        console.error('ERRO DETALHADO DA API:', error);
        textBox.innerText = `⚠️ ${error.message || 'Falha de Conexão com a IA.'}`;
    }
}

function usarOraculo() {
    if (activeGame.revealed || !activeGame.currentQuestion) return;

    clearInterval(timerInterval);
    soundMagic();

    const team = gameData.teams[activeGame.currentTeamIdx];
    if (team) {
        team.score = applyScoreDelta(team.score, SCORE_RULES.ORACLE);
    }
    saveToStorage();
    renderScoreboard();

    const prompt = buildOraclePrompt(activeGame.currentQuestion);
    chamarGemini(prompt, 'ai-feedback-text');
}

function explicarErroComIA(letraErrada) {
    if (!activeGame.currentQuestion) return;
    const prompt = buildErrorExplanationPrompt(activeGame.currentQuestion, letraErrada);
    chamarGemini(prompt, 'ai-feedback-text');
}

Object.assign(window, {
    switchTab,
    addTeam,
    removeTeam,
    addCollection,
    deleteCollection,
    selectCollection,
    selectCollectionByIndex,
    deleteCollectionByIndex,
    addQuestion,
    deleteQuestion,
    updateManualScore,
    startGame,
    encerrarPartida,
    drawQuestion,
    startCountdown,
    verificarResposta,
    usarOraculo,
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}