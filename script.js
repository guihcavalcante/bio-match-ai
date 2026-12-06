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
    validateCollectionName,
    validateQuestionInput,
    mergePortalAndLocalCollections,
} from './lib/game-logic.js';
import {
    initFirebase,
    signInAdminWithGoogle,
    signOutAdmin,
    checkIsPortalAdmin,
    fetchGlobalPortalCollections,
    createGlobalPortalCollection,
    deleteGlobalPortalCollection,
    addGlobalPortalQuestion,
    deleteGlobalPortalQuestion,
} from './lib/firebase-client.js';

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
// 2. SISTEMA CENTRAL, BANCO LOCAL E PORTAL GLOBAL
// ==========================================
let gameData = { teams: [], collections: {}, selectedCollectionKey: null };
let portalState = {
    firebaseReady: false,
    user: null,
    isAdmin: false,
    globalCollections: [],
    loadingGlobal: false,
};
let activeGame = { isRunning: false, remainingQuestions: [], currentQuestion: null, revealed: false, currentTeamIdx: -1 };
let timerInterval = null;
let typingInterval = null;
let timeLeft = 30;

// Dados de Exemplo Base (Locais)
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

function getMergedCollections() {
    return mergePortalAndLocalCollections(portalState.globalCollections, gameData.collections);
}

function findMergedCollection(key) {
    return getMergedCollections().find((col) => col.key === key) || null;
}

async function initApp() {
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
        const merged = getMergedCollections();
        if (merged.length > 0 && gameData.teams.length > 0) {
            document.getElementById('game-collection-select').value = merged[0].key;
            document.getElementById('game-active-team').value = '0';
            startGame();
        }
    }

    // Inicializa Firebase (Auth + Firestore) em segundo plano para carregar banco global
    const fb = await initFirebase(handleAuthStateChanged);
    portalState.firebaseReady = fb.ready;
    if (fb.ready) {
        await refreshGlobalBank(true);
    }
    renderAdminUI();
}

async function handleAuthStateChanged(user) {
    portalState.user = user;
    if (!user) {
        portalState.isAdmin = false;
        renderAdminUI();
        updateUI();
        return;
    }

    try {
        portalState.isAdmin = await checkIsPortalAdmin(user);
    } catch (error) {
        console.error('Erro ao verificar permissão de admin:', error);
        portalState.isAdmin = false;
    }

    if (!portalState.isAdmin) {
        showBanner(
            'admin-feedback',
            '⚠️ Esta conta não tem permissão de Administrador do Portal. Você continua podendo adicionar coleções e perguntas normalmente, salvas apenas no seu computador.',
            'warning',
        );
    } else {
        showBanner(
            'admin-feedback',
            '✅ Acesso de Administrador confirmado! As coleções e perguntas que você adicionar serão publicadas para todos os visitantes.',
            'success',
        );
    }

    renderAdminUI();
    updateUI();
}

async function handleAdminLogin() {
    if (!portalState.firebaseReady) {
        showBanner('admin-feedback', '⚠️ Serviço de autenticação indisponível no momento.', 'error');
        return;
    }
    const btn = document.getElementById('btn-admin-login');
    if (btn) btn.disabled = true;
    showBanner('admin-feedback', 'Abrindo login Google...', 'info');

    try {
        await signInAdminWithGoogle();
    } catch (error) {
        const code = error?.code || '';
        if (code === 'auth/popup-closed-by-user' || code === 'auth/cancelled-popup-request') {
            showBanner('admin-feedback', 'Login cancelado. Você continua no Modo Local.', 'warning');
        } else if (code === 'auth/unauthorized-domain') {
            showBanner(
                'admin-feedback',
                '⚠️ Este domínio ainda não está autorizado no Firebase Auth. Adicione-o em Firebase Console > Authentication > Authorized domains.',
                'error',
            );
        } else {
            showBanner('admin-feedback', `⚠️ Não foi possível entrar: ${error?.message || 'erro desconhecido'}`, 'error');
        }
    } finally {
        if (btn) btn.disabled = false;
    }
}

async function handleAdminLogout() {
    try {
        await signOutAdmin();
        showBanner('admin-feedback', 'Você saiu do Modo Administrador. Novas alterações serão salvas localmente neste computador.', 'info');
    } catch (error) {
        showBanner('admin-feedback', `⚠️ Erro ao sair: ${error?.message || 'tente novamente'}`, 'error');
    }
}

async function refreshGlobalBank(silent = false) {
    if (!portalState.firebaseReady) return;
    portalState.loadingGlobal = true;
    if (!silent) {
        showBanner('admin-feedback', 'Sincronizando banco global do portal...', 'info');
    }

    try {
        portalState.globalCollections = await fetchGlobalPortalCollections();
        if (!silent) {
            showBanner('admin-feedback', '✅ Banco global atualizado com sucesso!', 'success');
        }
    } catch (error) {
        console.error('Erro ao carregar banco global:', error);
        if (!silent) {
            showBanner('admin-feedback', '⚠️ Não foi possível carregar as perguntas globais agora. O modo local continua funcionando.', 'warning');
        }
    } finally {
        portalState.loadingGlobal = false;
        renderAdminUI();
        updateUI();
    }
}

function saveToStorage() {
    localStorage.setItem('biomatch_v4', JSON.stringify(gameData));
}

function showBanner(elementId, message, variant = 'info') {
    const el = document.getElementById(elementId);
    if (!el) return;
    if (!message) {
        el.textContent = '';
        el.classList.add('hidden');
        return;
    }

    const styles = {
        success: 'text-emerald-300 bg-emerald-950/60 border-emerald-700/60',
        warning: 'text-amber-300 bg-amber-950/60 border-amber-700/60',
        error: 'text-red-300 bg-red-950/60 border-red-700/60',
        info: 'text-purple-200 bg-purple-950/50 border-purple-700/50',
    };
    el.className = `text-sm rounded-xl px-4 py-2.5 border ${styles[variant] || styles.info}`;
    el.textContent = message;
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
    renderAdminUI();
    renderTeamsList();
    renderCollectionsList();
    renderQuestionsPool();
    renderGameSelects();
    renderScoreboard();
}

function renderAdminUI() {
    const roleBadge = document.getElementById('admin-role-badge');
    const userInfo = document.getElementById('admin-user-info');
    const userEmail = document.getElementById('admin-user-email');
    const loginBtn = document.getElementById('btn-admin-login');
    const storageBanner = document.getElementById('storage-mode-banner');
    const storageText = document.getElementById('storage-mode-text');
    const saveQuestionBtn = document.getElementById('btn-save-question');

    const totalGlobalCols = portalState.globalCollections.length;
    const totalGlobalQs = portalState.globalCollections.reduce((acc, col) => acc + (col.questions?.length || 0), 0);

    const colsCountEl = document.getElementById('admin-global-collections-count');
    const qsCountEl = document.getElementById('admin-global-questions-count');
    if (colsCountEl) colsCountEl.textContent = String(totalGlobalCols);
    if (qsCountEl) qsCountEl.textContent = String(totalGlobalQs);

    if (portalState.user) {
        userInfo?.classList.remove('hidden');
        if (userEmail) userEmail.textContent = portalState.user.email || portalState.user.displayName || portalState.user.uid;
        loginBtn?.classList.add('hidden');
    } else {
        userInfo?.classList.add('hidden');
        loginBtn?.classList.remove('hidden');
    }

    if (portalState.isAdmin) {
        if (roleBadge) {
            roleBadge.textContent = '🌐 Admin do Portal (Global)';
            roleBadge.className = 'text-xs font-bold px-3 py-1 rounded-lg bg-emerald-950 text-emerald-300 border border-emerald-600/60 w-fit';
        }
        if (storageBanner) {
            storageBanner.className = 'bg-emerald-950/40 border border-emerald-700/60 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm';
        }
        if (storageText) {
            storageText.textContent = '🌐 Modo Administrador ativo: novas coleções e perguntas serão publicadas para TODOS os visitantes do portal.';
            storageText.className = 'text-emerald-200 font-medium';
        }
        if (saveQuestionBtn) saveQuestionBtn.textContent = '🌐 Publicar Pergunta (Global)';
    } else {
        if (roleBadge) {
            roleBadge.textContent = portalState.user ? '💻 Sem Permissão Admin (Local)' : '💻 Modo Local';
            roleBadge.className = 'text-xs font-bold px-3 py-1 rounded-lg bg-gray-800 text-gray-300 border border-gray-700 w-fit';
        }
        if (storageBanner) {
            storageBanner.className = 'bg-gray-900 border border-gray-700 rounded-xl px-4 py-3 flex flex-col sm:flex-row sm:items-center justify-between gap-2 text-sm';
        }
        if (storageText) {
            storageText.textContent = '💻 Modo Local: novas coleções e perguntas ficam salvas apenas neste computador.';
            storageText.className = 'text-gray-300';
        }
        if (saveQuestionBtn) saveQuestionBtn.textContent = '💻 Salvar Pergunta (Local)';
    }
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
    const merged = getMergedCollections();
    const listEl = document.getElementById('collections-list');
    if (merged.length === 0) {
        listEl.innerHTML = `<p class="text-xs text-gray-500 py-2">Nenhuma coleção cadastrada ainda.</p>`;
        return;
    }

    listEl.innerHTML = merged
        .map((col, idx) => {
            const isSelected = gameData.selectedCollectionKey === col.key;
            const badge =
                col.scope === 'global'
                    ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-700/60">🌐 Portal</span>`
                    : `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-gray-900 text-gray-300 border border-gray-700">💻 Local</span>`;
            const canDelete = col.scope === 'local' || portalState.isAdmin;
            const deleteBtn = canDelete
                ? `<button type="button" onclick="deleteCollectionByIndex(${idx}, event)" aria-label="Excluir coleção ${escapeHtml(col.name)}" class="text-red-400 hover:text-red-300 ml-2">🗑️</button>`
                : '';

            return `<div class="p-2 rounded ${isSelected ? 'bg-gray-700 border border-emerald-500/60' : 'bg-gray-800 hover:bg-gray-700'} flex justify-between items-center text-sm mt-2 transition-colors">
                <button type="button" onclick="selectCollectionByIndex(${idx})" class="flex-1 text-left cursor-pointer flex items-center gap-2 min-w-0">
                    <span class="truncate">${escapeHtml(col.name)}</span>
                    ${badge}
                    <span class="text-xs text-gray-400">(${col.questions.length})</span>
                </button>
                ${deleteBtn}
            </div>`;
        })
        .join('');
}

async function addCollection(e) {
    e.preventDefault();
    const input = document.getElementById('collection-name-input');
    const validation = validateCollectionName(input.value);
    if (!validation.valid) {
        showBanner('question-bank-feedback', `⚠️ ${validation.error}`, 'warning');
        return;
    }

    const name = validation.name;

    if (portalState.isAdmin && portalState.firebaseReady) {
        try {
            const existingGlobal = portalState.globalCollections.find((c) => c.name === name);
            if (!existingGlobal) {
                const created = await createGlobalPortalCollection(name);
                portalState.globalCollections.push(created);
            }
            input.value = '';
            showBanner('question-bank-feedback', `🌐 Coleção "${name}" publicada para todos os visitantes do portal!`, 'success');
            updateUI();
            selectCollection(name);
        } catch (error) {
            console.error('Erro ao criar coleção global:', error);
            showBanner('question-bank-feedback', '⚠️ Falha ao publicar coleção global no servidor.', 'error');
        }
        return;
    }

    // Modo Local (sem login admin)
    if (!gameData.collections[name]) {
        gameData.collections[name] = [];
    }
    input.value = '';
    saveToStorage();
    showBanner('question-bank-feedback', `💻 Coleção "${name}" salva localmente neste computador.`, 'info');
    updateUI();
    selectCollection(name);
}

function selectCollectionByIndex(idx) {
    const col = getMergedCollections()[idx];
    if (col) selectCollection(col.key);
}

async function deleteCollectionByIndex(idx, ev) {
    if (ev) ev.stopPropagation();
    const col = getMergedCollections()[idx];
    if (!col) return;

    if (col.scope === 'global') {
        if (!portalState.isAdmin) {
            showBanner('question-bank-feedback', '⚠️ Apenas o administrador pode excluir coleções globais do portal.', 'warning');
            return;
        }
        try {
            await deleteGlobalPortalCollection(col.globalId);
            portalState.globalCollections = portalState.globalCollections.filter((c) => c.id !== col.globalId);
            if (gameData.collections[col.name]) {
                delete gameData.collections[col.name];
                saveToStorage();
            }
            showBanner('question-bank-feedback', `🌐 Coleção global "${col.name}" removida do portal.`, 'info');
        } catch (error) {
            console.error('Erro ao excluir coleção global:', error);
            showBanner('question-bank-feedback', '⚠️ Não foi possível excluir a coleção global.', 'error');
            return;
        }
    } else {
        delete gameData.collections[col.name];
        saveToStorage();
        showBanner('question-bank-feedback', `💻 Coleção local "${col.name}" removida deste computador.`, 'info');
    }

    if (gameData.selectedCollectionKey === col.key) {
        selectCollection(null);
    }
    updateUI();
}

function selectCollection(key) {
    gameData.selectedCollectionKey = key;
    const col = key ? findMergedCollection(key) : null;
    document.getElementById('selected-collection-title').innerText = col ? col.name : 'Nenhuma';
    if (col) {
        document.getElementById('form-add-question').classList.remove('hidden');
        renderQuestionsPool();
    } else {
        document.getElementById('form-add-question').classList.add('hidden');
        document.getElementById('questions-pool-list').innerHTML = '';
    }
    renderCollectionsList();
}

function renderQuestionsPool() {
    const poolEl = document.getElementById('questions-pool-list');
    if (!gameData.selectedCollectionKey) {
        poolEl.innerHTML = '';
        return;
    }
    const col = findMergedCollection(gameData.selectedCollectionKey);
    if (!col) {
        document.getElementById('selected-collection-title').innerText = 'Nenhuma';
        document.getElementById('form-add-question').classList.add('hidden');
        poolEl.innerHTML = '';
        return;
    }

    if (col.questions.length === 0) {
        poolEl.innerHTML = `<p class="text-xs text-gray-500 py-2">Nenhuma pergunta nesta coleção ainda.</p>`;
        return;
    }

    poolEl.innerHTML = col.questions
        .map((q, i) => {
            const badge =
                q.scope === 'global'
                    ? `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-emerald-950 text-emerald-300 border border-emerald-700/60 shrink-0">🌐 Portal</span>`
                    : `<span class="text-[10px] font-bold px-1.5 py-0.5 rounded bg-gray-900 text-gray-300 border border-gray-700 shrink-0">💻 Local</span>`;
            const canDelete = q.scope === 'local' || portalState.isAdmin;
            const deleteBtn = canDelete
                ? `<button type="button" onclick="deleteQuestion(${i})" aria-label="Excluir questão ${i + 1}" class="text-red-400 font-bold ml-3 hover:text-red-300 shrink-0">X</button>`
                : '';

            return `<div class="bg-gray-800 p-3 text-xs flex justify-between items-center gap-2 mt-1 rounded border border-gray-700">
                <div class="flex items-center gap-2 min-w-0">
                    ${badge}
                    <span class="break-words">${escapeHtml(q.text)}</span>
                </div>
                ${deleteBtn}
            </div>`;
        })
        .join('');
}

async function addQuestion(e) {
    e.preventDefault();
    if (!gameData.selectedCollectionKey) return;

    const col = findMergedCollection(gameData.selectedCollectionKey);
    if (!col) return;

    const validation = validateQuestionInput({
        text: document.getElementById('q-text').value,
        optA: document.getElementById('q-optA').value,
        optB: document.getElementById('q-optB').value,
        optC: document.getElementById('q-optC').value,
        correct: document.getElementById('q-correct').value,
    });

    if (!validation.valid) {
        showBanner('question-bank-feedback', `⚠️ ${validation.error}`, 'warning');
        return;
    }

    const qData = validation.question;

    if (portalState.isAdmin && portalState.firebaseReady) {
        try {
            let targetGlobalId = col.globalId;
            if (!targetGlobalId) {
                // Admin adicionando pergunta em coleção que só existia localmente -> promove coleção para global
                const createdCol = await createGlobalPortalCollection(col.name);
                portalState.globalCollections.push(createdCol);
                targetGlobalId = createdCol.id;
            }
            const createdQ = await addGlobalPortalQuestion(targetGlobalId, qData);
            const targetCol = portalState.globalCollections.find((c) => c.id === targetGlobalId);
            if (targetCol) {
                targetCol.questions.push(createdQ);
            }
            clearQuestionForm();
            showBanner('question-bank-feedback', '🌐 Pergunta publicada no portal! Todos os visitantes já podem jogar com ela.', 'success');
            updateUI();
        } catch (error) {
            console.error('Erro ao publicar pergunta global:', error);
            showBanner('question-bank-feedback', '⚠️ Não foi possível publicar a pergunta global.', 'error');
        }
        return;
    }

    // Modo Local (sem login admin)
    if (!Array.isArray(gameData.collections[col.name])) {
        gameData.collections[col.name] = [];
    }
    gameData.collections[col.name].push(qData);
    clearQuestionForm();
    saveToStorage();
    showBanner('question-bank-feedback', '💻 Pergunta salva localmente apenas neste computador.', 'info');
    updateUI();
}

function clearQuestionForm() {
    document.getElementById('q-text').value = '';
    document.getElementById('q-optA').value = '';
    document.getElementById('q-optB').value = '';
    document.getElementById('q-optC').value = '';
}

async function deleteQuestion(idx) {
    if (!gameData.selectedCollectionKey) return;
    const col = findMergedCollection(gameData.selectedCollectionKey);
    if (!col || !col.questions[idx]) return;

    const target = col.questions[idx];
    if (target.scope === 'global') {
        if (!portalState.isAdmin) {
            showBanner('question-bank-feedback', '⚠️ Apenas o administrador pode excluir perguntas globais.', 'warning');
            return;
        }
        try {
            await deleteGlobalPortalQuestion(target.globalCollectionId, target.id);
            const globalCol = portalState.globalCollections.find((c) => c.id === target.globalCollectionId);
            if (globalCol) {
                globalCol.questions = globalCol.questions.filter((q) => q.id !== target.id);
            }
            showBanner('question-bank-feedback', '🌐 Pergunta global removida do portal.', 'info');
            updateUI();
        } catch (error) {
            console.error('Erro ao excluir pergunta global:', error);
            showBanner('question-bank-feedback', '⚠️ Não foi possível excluir a pergunta global.', 'error');
        }
        return;
    }

    const localArr = gameData.collections[target.localCollectionName];
    if (Array.isArray(localArr)) {
        localArr.splice(target.localIndex, 1);
        saveToStorage();
        showBanner('question-bank-feedback', '💻 Pergunta local removida deste computador.', 'info');
        updateUI();
    }
}

function renderGameSelects() {
    const colSelect = document.getElementById('game-collection-select');
    const teamSelect = document.getElementById('game-active-team');
    const prevCol = colSelect.value;
    const prevTeam = teamSelect.value;

    const merged = getMergedCollections();

    colSelect.innerHTML =
        `<option value="">Selecione o Banco de Dados...</option>` +
        merged
            .map((c) => {
                const icon = c.scope === 'global' ? '🌐' : '💻';
                return `<option value="${escapeHtml(c.key)}">${icon} ${escapeHtml(c.name)} (${c.questions.length})</option>`;
            })
            .join('');

    teamSelect.innerHTML =
        `<option value="">Selecione a Primeira Equipe...</option>` +
        gameData.teams.map((t, idx) => `<option value="${idx}">${escapeHtml(t.name)}</option>`).join('');

    if (prevCol && merged.some((c) => c.key === prevCol)) colSelect.value = prevCol;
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

    const col = findMergedCollection(key);
    const questions = col ? col.questions : [];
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
    handleAdminLogin,
    handleAdminLogout,
    refreshGlobalBank,
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}