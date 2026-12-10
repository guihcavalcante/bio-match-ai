import {
    SCORE_RULES,
    QUESTION_TYPES,
    MULTIPLE_OPTION_LETTERS,
    BLUEPRINT_LIMITS,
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
    getAiCacheKey,
    countCollectionOfflineAiCoverage,
    isRetryableHttpStatus,
    classifyGeminiClientError,
    resolveGeminiApiUrl,
    resolveHealthApiUrl,
    resolveGeminiBatchApiUrl,
    validateCollectionName,
    validateQuestionInput,
    mergePortalAndLocalCollections,
    DEFAULT_SETTINGS,
    normalizeSettings,
    computeMatchSummary,
    buildOfflineBackupPayload,
    mergeOfflineBackupPayload,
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
let appSettings = { ...DEFAULT_SETTINGS };

function initAudio() {
    if (!appSettings.soundEnabled || !AudioContextClass) return;
    if (!audioCtx) audioCtx = new AudioContextClass();
    if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {});
}

function playTone(freq, type, duration, vol = 0.1) {
    if (!appSettings.soundEnabled || !audioCtx) return;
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

function soundTick() { initAudio(); playTone(760, 'sine', 0.05, 0.05); }
function soundSuccess() { initAudio(); playTone(523.25, 'sine', 0.1, 0.16); setTimeout(() => playTone(659.25, 'sine', 0.24, 0.16), 90); }
function soundError() { initAudio(); playTone(175, 'triangle', 0.32, 0.15); }
function soundMagic() { initAudio(); playTone(784, 'sine', 0.28, 0.07); setTimeout(() => playTone(1046.5, 'sine', 0.32, 0.07), 110); }

// ==========================================
// 2. CONFIGURAÇÕES (TEMA, SOM, TEMPO, ESCALA)
// ==========================================
const SETTINGS_STORAGE_KEY = 'biomatch_settings_v1';

function loadSettings() {
    try {
        const raw = localStorage.getItem(SETTINGS_STORAGE_KEY);
        appSettings = normalizeSettings(raw ? JSON.parse(raw) : DEFAULT_SETTINGS);
    } catch {
        appSettings = { ...DEFAULT_SETTINGS };
    }
    applySettingsToDOM();
}

function saveSettings() {
    localStorage.setItem(SETTINGS_STORAGE_KEY, JSON.stringify(appSettings));
    applySettingsToDOM();
}

function applySettingsToDOM() {
    const isDark = appSettings.theme === 'dark';
    document.documentElement.classList.toggle('dark', isDark);
    document.documentElement.classList.toggle('text-scale-large', appSettings.textScale === 'large');
    renderSettingsControls();
    updateSetupPreview();
}

function renderSettingsControls() {
    const syncSegment = (selector, matchValue) => {
        document.querySelectorAll(selector).forEach((btn) => {
            const attrName = selector.slice(1, -1);
            const isSelected = btn.getAttribute(attrName) === String(matchValue);
            btn.setAttribute('aria-pressed', String(isSelected));
        });
    };

    syncSegment('[data-setting-theme]', appSettings.theme);
    syncSegment('[data-setting-sound]', appSettings.soundEnabled);
    syncSegment('[data-setting-duration]', appSettings.roundDuration);
    syncSegment('[data-setting-scale]', appSettings.textScale);
}

function openSettings() {
    const modal = document.getElementById('settings-modal');
    const toggle = document.getElementById('btn-settings-toggle');
    if (!modal) return;
    modal.classList.remove('hidden');
    if (toggle) toggle.setAttribute('aria-expanded', 'true');
    cancelResetScores();
    renderSettingsControls();
}

function closeSettings() {
    const modal = document.getElementById('settings-modal');
    const toggle = document.getElementById('btn-settings-toggle');
    if (!modal) return;
    modal.classList.add('hidden');
    if (toggle) toggle.setAttribute('aria-expanded', 'false');
    cancelResetScores();
}

function setTheme(theme) {
    appSettings = normalizeSettings({ ...appSettings, theme });
    saveSettings();
}

function setSoundEnabled(enabled) {
    appSettings = normalizeSettings({ ...appSettings, soundEnabled: Boolean(enabled) });
    saveSettings();
    if (appSettings.soundEnabled) soundTick();
}

function setRoundDuration(seconds) {
    appSettings = normalizeSettings({ ...appSettings, roundDuration: Number(seconds) });
    saveSettings();
    if (!activeGame.isRunning || (!timerRunning && !activeGame.revealed)) {
        timeLeft = appSettings.roundDuration;
        updateTimerVisual();
    }
}

function setTextScale(scale) {
    appSettings = normalizeSettings({ ...appSettings, textScale: scale });
    saveSettings();
}

function promptResetScores() {
    document.getElementById('reset-score-default')?.classList.add('hidden');
    document.getElementById('reset-score-confirm')?.classList.remove('hidden');
}

function cancelResetScores() {
    document.getElementById('reset-score-confirm')?.classList.add('hidden');
    document.getElementById('reset-score-default')?.classList.remove('hidden');
}

function confirmResetScores() {
    gameData.teams.forEach((team) => {
        team.score = 0;
    });
    saveToStorage();
    renderScoreboard();
    renderTeamsList();
    renderSetupPickers();
    cancelResetScores();
}

// ==========================================
// 3. SISTEMA CENTRAL, BANCO LOCAL E PORTAL GLOBAL
// ==========================================
let gameData = { teams: [], collections: {}, selectedCollectionKey: null };
let portalState = {
    firebaseReady: false,
    user: null,
    isAdmin: false,
    globalCollections: [],
    loadingGlobal: false,
};
let setupSelection = {
    collectionKey: '',
    teamIdx: '',
};
let activeGame = {
    isRunning: false,
    collectionKey: '',
    totalQuestions: 0,
    questionNumber: 0,
    remainingQuestions: [],
    currentQuestion: null,
    revealed: false,
    currentTeamIdx: -1,
};
let activeTabId = 'tab-jogo';
let composerOpen = false;
let composerState = {
    type: QUESTION_TYPES.MULTIPLE,
    options: ['', '', ''],
    correctMultiple: 'A',
    correctBoolean: 'V',
};
const AI_CACHE_STORAGE_KEY = 'biomatch_ai_cache_v1';
let aiCache = {};
let aiRequestToken = 0;
let lastFailedAiAction = null;
let offlinePrepState = {
    running: false,
    cancelRequested: false,
    collectionKey: '',
    done: 0,
    total: 0,
    cooldownSeconds: 0,
};
let expandedQuestionIndices = new Set();
let showAllQuestionDetails = false;
let timerInterval = null;
let timerRunning = false;
let typingInterval = null;
let timeLeft = DEFAULT_SETTINGS.roundDuration;

function loadAiCache() {
    try {
        const raw = localStorage.getItem(AI_CACHE_STORAGE_KEY);
        const parsed = raw ? JSON.parse(raw) : {};
        aiCache = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {};
    } catch {
        aiCache = {};
    }
}

function saveAiCache() {
    try {
        localStorage.setItem(AI_CACHE_STORAGE_KEY, JSON.stringify(aiCache));
    } catch (error) {
        console.warn('Não foi possível salvar cache local da IA:', error);
    }
}

function warmUpApiServer() {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) return;
    const healthUrl = resolveHealthApiUrl(window.location.hostname);
    fetch(healthUrl, { method: 'GET', cache: 'no-store' }).catch(() => {});
}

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
    loadSettings();
    loadAiCache();
    warmUpApiServer();
    timeLeft = appSettings.roundDuration;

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

    const merged = getMergedCollections();
    if (!gameData.selectedCollectionKey && merged.length > 0) {
        gameData.selectedCollectionKey = merged[0].key;
    }

    saveToStorage();
    renderComposerForm();
    updateUI();

    document.addEventListener('keydown', handleGlobalKeydown);

    const params = new URLSearchParams(window.location.search);
    if (params.get('autostart') === '1') {
        const currentMerged = getMergedCollections();
        if (currentMerged.length > 0 && gameData.teams.length > 0) {
            setupSelection.collectionKey = currentMerged[0].key;
            setupSelection.teamIdx = '0';
            syncHiddenSelects();
            startGame();
        }
    }

    const fb = await initFirebase(handleAuthStateChanged);
    portalState.firebaseReady = fb.ready;
    if (fb.ready) {
        await refreshGlobalBank(true);
    }
    renderAdminUI();
}

function handleGlobalKeydown(e) {
    if (e.key === 'Escape') {
        closeSettings();
        return;
    }

    const tag = e.target?.tagName?.toLowerCase();
    const isTyping = tag === 'input' || tag === 'textarea' || tag === 'select' || e.target?.isContentEditable;
    const settingsOpen = !document.getElementById('settings-modal')?.classList.contains('hidden');
    if (isTyping || settingsOpen || activeTabId !== 'tab-jogo' || !activeGame.isRunning) {
        return;
    }

    const key = e.key.toLowerCase();
    if (!activeGame.revealed && activeGame.currentQuestion) {
        const entries = getQuestionOptionEntries(activeGame.currentQuestion);
        const optionKeys = entries.map(([k]) => k);
        const upperKey = key.toUpperCase();

        if (optionKeys.includes(upperKey)) {
            e.preventDefault();
            verificarResposta(upperKey);
            return;
        }
        const numIdx = Number.parseInt(key, 10) - 1;
        if (Number.isInteger(numIdx) && numIdx >= 0 && numIdx < optionKeys.length) {
            e.preventDefault();
            verificarResposta(optionKeys[numIdx]);
            return;
        }
        if (e.code === 'Space') {
            e.preventDefault();
            toggleCountdown();
            return;
        }
    }

    if (key === 'n') {
        e.preventDefault();
        drawQuestion();
    }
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
            'Esta conta não tem permissão de Administrador do Portal. Você continua podendo adicionar coleções e perguntas normalmente, salvas apenas no seu computador.',
            'warning',
        );
    } else {
        showBanner(
            'admin-feedback',
            'Acesso de Administrador confirmado. As coleções e perguntas que você adicionar serão publicadas para todos os visitantes.',
            'success',
        );
    }

    renderAdminUI();
    updateUI();
}

async function handleAdminLogin() {
    if (!portalState.firebaseReady) {
        showBanner('admin-feedback', 'Serviço de autenticação indisponível no momento.', 'error');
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
                'Este domínio ainda não está autorizado no Firebase Auth. Adicione-o em Firebase Console > Authentication > Authorized domains.',
                'error',
            );
        } else {
            showBanner('admin-feedback', `Não foi possível entrar: ${error?.message || 'erro desconhecido'}`, 'error');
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
        showBanner('admin-feedback', `Erro ao sair: ${error?.message || 'tente novamente'}`, 'error');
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
            showBanner('admin-feedback', 'Banco global atualizado com sucesso.', 'success');
        }
    } catch (error) {
        console.error('Erro ao carregar banco global:', error);
        if (!silent) {
            showBanner('admin-feedback', 'Não foi possível carregar as perguntas globais agora. O modo local continua funcionando.', 'warning');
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

    const variantClass = {
        success: 'status-banner-success',
        warning: 'status-banner-warning',
        error: 'status-banner-error',
        info: 'status-banner-info',
    }[variant] || 'status-banner-info';

    el.className = `status-banner ${variantClass} rounded-md px-4 py-3 text-sm`;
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
    activeTabId = tabId;
    document.querySelectorAll('.tab-content').forEach((el) => el.classList.add('hidden'));
    const target = document.getElementById(tabId);
    if (target) target.classList.remove('hidden');

    document.querySelectorAll('[data-tab]').forEach((btn) => {
        if (btn.dataset.tab === tabId) {
            btn.setAttribute('aria-current', 'page');
        } else {
            btn.removeAttribute('aria-current');
        }
    });

    if (tabId === 'tab-questoes') {
        expandedQuestionIndices.clear();
        showAllQuestionDetails = false;
        const merged = getMergedCollections();
        if (!gameData.selectedCollectionKey && merged.length > 0) {
            selectCollection(merged[0].key);
        } else {
            renderCollectionsList();
            renderQuestionsPool();
        }
    }
}

// ==========================================
// 4. ATUALIZAÇÕES DE INTERFACE (UI)
// ==========================================
function updateUI() {
    renderAdminUI();
    renderTeamsList();
    renderCollectionsList();
    renderQuestionsPool();
    renderSetupPickers();
    renderScoreboard();
    updateSetupPreview();
}

function syncHiddenSelects() {
    const colSelect = document.getElementById('game-collection-select');
    const teamSelect = document.getElementById('game-active-team');
    if (colSelect) colSelect.value = setupSelection.collectionKey;
    if (teamSelect) teamSelect.value = setupSelection.teamIdx;
}

function handleSetupSelectSync() {
    const colSelect = document.getElementById('game-collection-select');
    const teamSelect = document.getElementById('game-active-team');
    if (colSelect) setupSelection.collectionKey = colSelect.value;
    if (teamSelect) setupSelection.teamIdx = teamSelect.value;
    renderSetupPickers();
    updateSetupPreview();
}

function chooseSetupCollection(idx) {
    const col = getMergedCollections()[idx];
    if (!col) return;
    setupSelection.collectionKey = col.key;
    syncHiddenSelects();
    showSetupError('');
    renderSetupPickers();
    updateSetupPreview();
}

function chooseSetupTeam(idx) {
    if (!gameData.teams[idx]) return;
    setupSelection.teamIdx = String(idx);
    syncHiddenSelects();
    showSetupError('');
    renderSetupPickers();
    updateSetupPreview();
}

function renderSetupPickers() {
    const merged = getMergedCollections();
    const colSelect = document.getElementById('game-collection-select');
    const teamSelect = document.getElementById('game-active-team');
    const colGrid = document.getElementById('setup-collections-grid');
    const teamGrid = document.getElementById('setup-teams-grid');

    if (!setupSelection.collectionKey || !merged.some((c) => c.key === setupSelection.collectionKey)) {
        setupSelection.collectionKey = merged.length > 0 ? merged[0].key : '';
    }
    if (setupSelection.teamIdx === '' || !gameData.teams[Number(setupSelection.teamIdx)]) {
        setupSelection.teamIdx = gameData.teams.length > 0 ? '0' : '';
    }

    if (colSelect) {
        colSelect.innerHTML =
            `<option value="">Selecione a coleção...</option>` +
            merged
                .map((c) => {
                    const scopeLabel = c.scope === 'global' ? 'Portal' : 'Local';
                    return `<option value="${escapeHtml(c.key)}">${escapeHtml(c.name)} (${scopeLabel} · ${c.questions.length})</option>`;
                })
                .join('');
        colSelect.value = setupSelection.collectionKey;
    }

    if (teamSelect) {
        teamSelect.innerHTML =
            `<option value="">Selecione a primeira equipe...</option>` +
            gameData.teams.map((t, idx) => `<option value="${idx}">${escapeHtml(t.name)}</option>`).join('');
        teamSelect.value = setupSelection.teamIdx;
    }

    if (colGrid) {
        if (merged.length === 0) {
            colGrid.innerHTML = `<div class="sm:col-span-2 panel-subtle rounded-xl p-4 text-sm text-muted">
                Nenhuma coleção cadastrada. Crie uma coleção no Banco de Questões para começar.
            </div>`;
        } else {
            colGrid.innerHTML = merged
                .map((col, idx) => {
                    const selected = setupSelection.collectionKey === col.key;
                    const scopeLabel = col.scope === 'global' ? 'Portal' : 'Local';
                    const qCount = col.questions.length;
                    const qWord = qCount === 1 ? 'questão' : 'questões';
                    const ariaLabel = `${col.name} (${scopeLabel}, ${qCount} ${qWord})`;
                    return `<button type="button" onclick="chooseSetupCollection(${idx})" aria-label="${escapeHtml(ariaLabel)}" aria-pressed="${selected}" class="pick-card rounded-xl px-4 py-3.5 text-left flex items-center justify-between gap-3">
                        <div class="min-w-0">
                            <p class="text-sm font-semibold text-primary truncate">${escapeHtml(col.name)}</p>
                            <p class="text-xs text-muted mt-0.5">${qCount} ${qWord} · ${scopeLabel}</p>
                        </div>
                        <span class="h-5 w-5 rounded-full border ${selected ? 'border-[var(--brand)] bg-[var(--brand)] text-[var(--brand-ink)]' : 'border-soft bg-[var(--bg-surface)]'} inline-flex items-center justify-center shrink-0" aria-hidden="true">
                            ${selected ? '<svg width="11" height="11" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="3" stroke-linecap="round" stroke-linejoin="round"><polyline points="20 6 9 17 4 12"/></svg>' : ''}
                        </span>
                    </button>`;
                })
                .join('');
        }
    }

    if (teamGrid) {
        if (gameData.teams.length === 0) {
            teamGrid.innerHTML = `<p class="text-sm text-muted">Nenhuma equipe cadastrada. Adicione equipes na aba Equipes.</p>`;
        } else {
            teamGrid.innerHTML = gameData.teams
                .map((t, idx) => {
                    const selected = setupSelection.teamIdx === String(idx);
                    const initials = getTeamInitials(t.name);
                    const styleAttr = getTeamColorStyle(idx);
                    return `<button type="button" onclick="chooseSetupTeam(${idx})" aria-pressed="${selected}" style="${styleAttr}" class="pick-card rounded-xl pl-2.5 pr-4 h-11 text-sm font-medium inline-flex items-center gap-2.5 whitespace-nowrap">
                        <span class="team-avatar h-6 w-6 rounded-md font-heading font-bold text-[10px] tracking-wide inline-flex items-center justify-center shrink-0" aria-hidden="true">${initials}</span>
                        <span>${escapeHtml(t.name)}</span>
                        <span class="text-xs text-muted">${t.score} pts</span>
                    </button>`;
                })
                .join('');
        }
    }
}

function getTeamInitials(name) {
    const words = String(name || '').trim().split(/\s+/).filter(Boolean);
    const raw = words.length >= 2
        ? `${words[0].charAt(0)}${words[1].charAt(0)}`
        : (words[0] || '?').slice(0, 2);
    return escapeHtml(raw.toUpperCase());
}

function getTeamColorStyle(idx) {
    const slot = ((idx % 4) + 4) % 4;
    return `--team-accent: var(--team-${slot}); --team-soft: var(--team-${slot}-soft);`;
}

function updateSetupPreview() {
    const metaEl = document.getElementById('setup-preview-meta');
    if (!metaEl) return;
    metaEl.textContent = `+10 por acerto · -5 por erro · -3 pela dica IA · ${appSettings.roundDuration}s por questão`;
}

function renderAdminUI() {
    const roleBadge = document.getElementById('admin-role-badge');
    const userInfo = document.getElementById('admin-user-info');
    const userEmail = document.getElementById('admin-user-email');
    const loginBtn = document.getElementById('btn-admin-login');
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
            roleBadge.textContent = 'Admin ativo · Portal global';
            roleBadge.className = 'text-xs font-semibold text-brand whitespace-nowrap shrink-0 sm:pt-1.5';
        }
        if (storageText) {
            storageText.textContent = 'Modo administrador · novas coleções e perguntas são publicadas para todos os visitantes.';
            storageText.className = 'text-brand font-medium';
        }
        if (saveQuestionBtn) saveQuestionBtn.textContent = 'Publicar no portal';
    } else {
        if (roleBadge) {
            roleBadge.textContent = portalState.user ? 'Conta sem permissão Admin · Local' : 'Modo local';
            roleBadge.className = 'text-xs font-medium text-muted whitespace-nowrap shrink-0 sm:pt-1.5';
        }
        if (storageText) {
            storageText.textContent = 'Modo local · suas coleções e perguntas ficam salvas neste navegador.';
            storageText.className = 'text-secondary';
        }
        if (saveQuestionBtn) saveQuestionBtn.textContent = 'Salvar questão';
    }
}

function renderTeamsList() {
    const listEl = document.getElementById('teams-list');
    const countMeta = document.getElementById('teams-count-meta');
    if (countMeta) {
        const count = gameData.teams.length;
        countMeta.textContent = count === 1 ? '1 equipe' : `${count} equipes`;
    }

    if (!listEl) return;
    if (gameData.teams.length === 0) {
        listEl.innerHTML = `<li class="py-8 text-sm text-muted">Nenhuma equipe cadastrada ainda. Use o campo acima para adicionar a primeira.</li>`;
        return;
    }

    listEl.innerHTML = gameData.teams
        .map((t, idx) => {
            const safeName = escapeHtml(t.name);
            const initials = getTeamInitials(t.name);
            const styleAttr = getTeamColorStyle(idx);
            return `<li style="${styleAttr}" class="flex flex-wrap justify-between items-center py-3.5 gap-3">
                <div class="flex items-center gap-3 min-w-0">
                    <span class="team-avatar h-9 w-9 rounded-xl font-heading font-extrabold text-xs tracking-wide inline-flex items-center justify-center shrink-0" aria-hidden="true">${initials}</span>
                    <div class="min-w-0">
                        <p class="font-semibold text-sm text-primary truncate">${safeName}</p>
                        <p class="text-xs text-muted">${t.score} pontos</p>
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <button type="button" onclick="updateManualScore(${idx}, -10)" aria-label="Subtrair 10 pontos de ${safeName}" class="btn-secondary h-8 w-9 rounded-lg text-xs font-semibold">-10</button>
                    <button type="button" onclick="updateManualScore(${idx}, 10)" aria-label="Somar 10 pontos para ${safeName}" class="btn-secondary h-8 w-9 rounded-lg text-xs font-semibold text-brand">+10</button>
                    <button type="button" onclick="removeTeam(${idx})" aria-label="Remover ${safeName}" class="btn-ghost-danger h-8 px-2.5 rounded-lg text-xs font-medium shrink-0">
                        Remover
                    </button>
                </div>
            </li>`;
        })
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
    const countEl = document.getElementById('collections-count-meta');
    if (countEl) countEl.textContent = String(merged.length);
    if (!listEl) return;

    if (merged.length === 0) {
        listEl.innerHTML = `<p class="text-sm text-muted py-4">Nenhuma coleção cadastrada ainda.</p>`;
        return;
    }

    listEl.innerHTML = merged
        .map((col, idx) => {
            const isSelected = gameData.selectedCollectionKey === col.key;
            const scopeText = col.scope === 'global' ? 'Portal' : 'Local';
            const qWord = col.questions.length === 1 ? 'questão' : 'questões';
            const canDelete = col.scope === 'local' || portalState.isAdmin;
            const deleteBtn = canDelete
                ? `<button type="button" onclick="deleteCollectionByIndex(${idx}, event)" aria-label="Excluir coleção ${escapeHtml(col.name)}" class="h-8 w-8 inline-flex items-center justify-center rounded text-muted hover:text-[var(--danger-text)] hover:bg-[var(--danger-soft)] transition-colors shrink-0">
                    <svg width="14" height="14" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round"><path d="M3 6h18"/><path d="M8 6V4h8v2"/><path d="M19 6l-1 14H6L5 6"/></svg>
                   </button>`
                : '';

            return `<div class="pick-card ${isSelected ? 'is-selected' : ''} rounded-xl px-3.5 py-2.5 flex items-center justify-between gap-2">
                <button type="button" onclick="selectCollectionByIndex(${idx})" class="flex-1 text-left min-w-0">
                    <p class="text-sm font-semibold text-primary truncate">${escapeHtml(col.name)}</p>
                    <p class="text-xs text-muted mt-0.5">${col.questions.length} ${qWord} · ${scopeText}</p>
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
        showBanner('question-bank-feedback', validation.error, 'warning');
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
            showBanner('question-bank-feedback', `Coleção "${name}" publicada para todos os visitantes do portal.`, 'success');
            updateUI();
            selectCollection(name);
            toggleQuestionComposer(true);
        } catch (error) {
            console.error('Erro ao criar coleção global:', error);
            showBanner('question-bank-feedback', 'Falha ao publicar coleção global no servidor.', 'error');
        }
        return;
    }

    if (!gameData.collections[name]) {
        gameData.collections[name] = [];
    }
    input.value = '';
    saveToStorage();
    showBanner('question-bank-feedback', `Coleção "${name}" salva localmente neste computador.`, 'info');
    updateUI();
    selectCollection(name);
    toggleQuestionComposer(true);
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
            showBanner('question-bank-feedback', 'Apenas administradores podem excluir coleções globais do portal.', 'warning');
            return;
        }
        try {
            await deleteGlobalPortalCollection(col.globalId);
            portalState.globalCollections = portalState.globalCollections.filter((c) => c.id !== col.globalId);
            if (gameData.collections[col.name]) {
                delete gameData.collections[col.name];
                saveToStorage();
            }
            showBanner('question-bank-feedback', `Coleção global "${col.name}" removida do portal.`, 'info');
        } catch (error) {
            console.error('Erro ao excluir coleção global:', error);
            showBanner('question-bank-feedback', 'Não foi possível excluir a coleção global.', 'error');
            return;
        }
    } else {
        delete gameData.collections[col.name];
        saveToStorage();
        showBanner('question-bank-feedback', `Coleção local "${col.name}" removida deste computador.`, 'info');
    }

    if (gameData.selectedCollectionKey === col.key) {
        selectCollection(null);
    }
    updateUI();
}

function toggleQuestionComposer(forceState) {
    const form = document.getElementById('form-add-question');
    const btn = document.getElementById('btn-toggle-composer');
    if (!form) return;
    composerOpen = typeof forceState === 'boolean' ? forceState : !composerOpen;
    form.classList.toggle('hidden', !composerOpen);
    if (btn) {
        btn.textContent = composerOpen ? 'Ocultar formulário' : '+ Nova questão';
    }
    if (composerOpen) {
        renderComposerForm();
        document.getElementById('q-text')?.focus();
    }
}

function captureComposerOptionInputs() {
    const inputs = document.querySelectorAll('#composer-options-list input[data-opt-index]');
    if (inputs.length > 0) {
        composerState.options = Array.from(inputs).map((el) => el.value);
    }
    const correctSelect = document.getElementById('q-correct');
    if (correctSelect && correctSelect.value) {
        composerState.correctMultiple = correctSelect.value;
    }
}

function setComposerQuestionType(nextType) {
    captureComposerOptionInputs();
    composerState.type = nextType === QUESTION_TYPES.BOOLEAN ? QUESTION_TYPES.BOOLEAN : QUESTION_TYPES.MULTIPLE;
    renderComposerForm();
}

function setComposerBooleanAnswer(answerKey) {
    composerState.correctBoolean = answerKey === 'F' ? 'F' : 'V';
    renderComposerForm();
}

function addComposerOption() {
    captureComposerOptionInputs();
    if (composerState.options.length >= BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS) return;
    composerState.options.push('');
    renderComposerForm();
    const lastIdx = composerState.options.length - 1;
    document.querySelector(`#composer-options-list input[data-opt-index="${lastIdx}"]`)?.focus();
}

function removeComposerOption(idx) {
    captureComposerOptionInputs();
    if (composerState.options.length <= BLUEPRINT_LIMITS.MIN_MULTIPLE_OPTIONS) return;
    composerState.options.splice(idx, 1);
    const validLetters = MULTIPLE_OPTION_LETTERS.slice(0, composerState.options.length);
    if (!validLetters.includes(composerState.correctMultiple)) {
        composerState.correctMultiple = validLetters[0] || 'A';
    }
    renderComposerForm();
}

function renderComposerForm() {
    const isBoolean = composerState.type === QUESTION_TYPES.BOOLEAN;

    document.querySelectorAll('[data-composer-type]').forEach((btn) => {
        const active = btn.getAttribute('data-composer-type') === composerState.type;
        btn.setAttribute('aria-pressed', String(active));
    });

    const qLabel = document.getElementById('q-text-label');
    const qInput = document.getElementById('q-text');
    if (qLabel) qLabel.textContent = isBoolean ? 'Afirmação (Verdadeiro ou Falso)' : 'Pergunta';
    if (qInput) {
        qInput.placeholder = isBoolean
            ? 'Ex.: As briófitas possuem vasos condutores de seiva.'
            : 'Digite a pergunta...';
    }

    document.getElementById('composer-multiple-section')?.classList.toggle('hidden', isBoolean);
    document.getElementById('composer-boolean-section')?.classList.toggle('hidden', !isBoolean);
    document.getElementById('composer-correct-wrapper')?.classList.toggle('hidden', isBoolean);

    if (isBoolean) {
        document.querySelectorAll('#composer-options-list input').forEach((el) => {
            el.required = false;
            el.disabled = true;
        });
        document.querySelectorAll('[data-boolean-correct]').forEach((btn) => {
            const active = btn.getAttribute('data-boolean-correct') === composerState.correctBoolean;
            btn.setAttribute('aria-pressed', String(active));
        });
        return;
    }

    const listEl = document.getElementById('composer-options-list');
    const countEl = document.getElementById('composer-options-count');
    const addBtn = document.getElementById('btn-add-option');
    const correctSelect = document.getElementById('q-correct');

    const count = composerState.options.length;
    const canRemove = count > BLUEPRINT_LIMITS.MIN_MULTIPLE_OPTIONS;
    const canAdd = count < BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS;

    if (countEl) {
        countEl.textContent = `${count} de ${BLUEPRINT_LIMITS.MAX_MULTIPLE_OPTIONS} opções`;
    }
    if (addBtn) {
        addBtn.disabled = !canAdd;
        addBtn.classList.toggle('hidden', !canAdd);
    }

    if (listEl) {
        listEl.innerHTML = composerState.options
            .map((val, idx) => {
                const letter = MULTIPLE_OPTION_LETTERS[idx];
                const removeBtn = canRemove
                    ? `<button type="button" onclick="removeComposerOption(${idx})" aria-label="Remover alternativa ${letter}" class="h-10 w-10 inline-flex items-center justify-center rounded-xl text-muted hover:text-[var(--danger-text)] hover:bg-[var(--danger-soft)] transition-colors shrink-0">
                        <svg width="15" height="15" viewBox="0 0 24 24" fill="none" aria-hidden="true" stroke="currentColor" stroke-width="2.2" stroke-linecap="round"><path d="M18 6L6 18M6 6l12 12"/></svg>
                       </button>`
                    : '';
                return `<div class="flex items-center gap-2">
                    <span class="h-10 w-10 rounded-xl bg-[var(--bg-surface)] border border-soft font-heading font-bold text-xs text-secondary inline-flex items-center justify-center shrink-0" aria-hidden="true">${letter}</span>
                    <label for="q-opt-${letter}" class="sr-only">Alternativa ${letter}</label>
                    <input type="text" id="q-opt-${letter}" data-opt-index="${idx}" maxlength="200" value="${escapeHtml(val)}" placeholder="Alternativa ${letter}" required class="field-input flex-1 min-w-0 h-10 rounded-xl px-3.5 text-sm">
                    ${removeBtn}
                </div>`;
            })
            .join('');
    }

    if (correctSelect) {
        const letters = MULTIPLE_OPTION_LETTERS.slice(0, count);
        if (!letters.includes(composerState.correctMultiple)) {
            composerState.correctMultiple = letters[0] || 'A';
        }
        correctSelect.innerHTML = letters
            .map((letter) => `<option value="${letter}">${letter}</option>`)
            .join('');
        correctSelect.value = composerState.correctMultiple;
    }
}

function toggleQuestionDetails(idx) {
    if (expandedQuestionIndices.has(idx)) {
        expandedQuestionIndices.delete(idx);
    } else {
        expandedQuestionIndices.add(idx);
    }
    renderQuestionsPool();
}

function toggleAllQuestionDetails() {
    showAllQuestionDetails = !showAllQuestionDetails;
    if (!showAllQuestionDetails) {
        expandedQuestionIndices.clear();
    }
    renderQuestionsPool();
}

function selectCollection(key) {
    gameData.selectedCollectionKey = key;
    expandedQuestionIndices.clear();
    showAllQuestionDetails = false;
    saveToStorage();
    renderQuestionsPool();
    renderCollectionsList();
}

function renderQuestionsPool() {
    const poolEl = document.getElementById('questions-pool-list');
    const titleEl = document.getElementById('selected-collection-title');
    const scopeEl = document.getElementById('selected-collection-scope');
    const toggleBtn = document.getElementById('btn-toggle-composer');
    const detailsAllBtn = document.getElementById('btn-toggle-all-details');
    const offlineAiBtn = document.getElementById('btn-prepare-offline-ai');
    const cancelOfflineBtn = document.getElementById('btn-cancel-offline-ai');
    const formEl = document.getElementById('form-add-question');

    const col = gameData.selectedCollectionKey ? findMergedCollection(gameData.selectedCollectionKey) : null;

    if (!col) {
        if (titleEl) titleEl.textContent = 'Selecione uma coleção';
        if (scopeEl) scopeEl.textContent = '';
        toggleBtn?.classList.add('hidden');
        detailsAllBtn?.classList.add('hidden');
        offlineAiBtn?.classList.add('hidden');
        cancelOfflineBtn?.classList.add('hidden');
        formEl?.classList.add('hidden');
        composerOpen = false;
        if (poolEl) {
            poolEl.innerHTML = `<p class="text-sm text-muted py-8">Escolha uma coleção ao lado para consultar ou adicionar questões.</p>`;
        }
        return;
    }

    const qCount = col.questions.length;
    const qWord = qCount === 1 ? 'questão' : 'questões';
    const coverage = countCollectionOfflineAiCoverage(col.questions, aiCache);
    if (titleEl) titleEl.textContent = col.name;
    if (scopeEl) {
        const offlineMeta = coverage.ready > 0 ? ` · IA offline: ${coverage.ready}/${coverage.total}` : '';
        scopeEl.textContent = `${col.scope === 'global' ? 'Portal global' : 'Salva localmente'} · ${qCount} ${qWord}${offlineMeta}`;
    }
    toggleBtn?.classList.remove('hidden');
    if (toggleBtn) {
        toggleBtn.textContent = composerOpen ? 'Ocultar formulário' : '+ Nova questão';
    }
    if (offlineAiBtn) {
        offlineAiBtn.classList.toggle('hidden', qCount === 0);
        const isPreparingThis = offlinePrepState.running && offlinePrepState.collectionKey === col.key;
        offlineAiBtn.disabled = offlinePrepState.running;
        if (isPreparingThis && offlinePrepState.cooldownSeconds > 0) {
            offlineAiBtn.textContent = `Aguardando ${offlinePrepState.cooldownSeconds}s (${offlinePrepState.done}/${offlinePrepState.total})`;
        } else if (isPreparingThis) {
            offlineAiBtn.textContent = `Preparando IA (${offlinePrepState.done}/${offlinePrepState.total})...`;
        } else if (coverage.total > 0 && coverage.ready === coverage.total) {
            offlineAiBtn.textContent = `IA offline pronta (${coverage.ready}/${coverage.total})`;
        } else if (coverage.ready > 0) {
            offlineAiBtn.textContent = `Preparar IA offline (${coverage.ready}/${coverage.total})`;
        } else {
            offlineAiBtn.textContent = 'Preparar IA offline';
        }
    }
    if (cancelOfflineBtn) {
        const showCancel = offlinePrepState.running && offlinePrepState.collectionKey === col.key;
        cancelOfflineBtn.classList.toggle('hidden', !showCancel);
        cancelOfflineBtn.disabled = offlinePrepState.cancelRequested;
        cancelOfflineBtn.textContent = offlinePrepState.cancelRequested ? 'Parando...' : 'Parar';
    }
    if (detailsAllBtn) {
        detailsAllBtn.classList.toggle('hidden', qCount === 0);
        detailsAllBtn.setAttribute('aria-pressed', String(showAllQuestionDetails));
        detailsAllBtn.textContent = showAllQuestionDetails ? 'Ocultar respostas' : 'Mostrar respostas';
    }
    formEl?.classList.toggle('hidden', !composerOpen);

    if (col.questions.length === 0) {
        poolEl.innerHTML = `<div class="py-8 space-y-3">
            <p class="text-sm text-muted">Esta coleção ainda não tem perguntas.</p>
            <button type="button" onclick="toggleQuestionComposer(true)" class="btn-secondary h-9 px-4 rounded-xl text-xs font-semibold">
                Adicionar primeira questão
            </button>
        </div>`;
        return;
    }

    poolEl.innerHTML = col.questions
        .map((q, i) => {
            const scopeText = q.scope === 'global' ? 'Portal' : 'Local';
            const qType = getQuestionType(q);
            const entries = getQuestionOptionEntries(q);
            const typeText =
                qType === QUESTION_TYPES.BOOLEAN
                    ? 'V ou F'
                    : `Múltipla escolha (${entries.length} opções)`;
            const isExpanded = showAllQuestionDetails || expandedQuestionIndices.has(i);
            const canDelete = q.scope === 'local' || portalState.isAdmin;

            const detailsBtn = `<button type="button" onclick="toggleQuestionDetails(${i})" aria-expanded="${isExpanded}" class="btn-secondary h-8 px-2.5 rounded-lg text-xs font-medium whitespace-nowrap shrink-0">
                ${isExpanded ? 'Ocultar' : 'Ver detalhes'}
            </button>`;

            const deleteBtn = canDelete
                ? `<button type="button" onclick="deleteQuestion(${i})" aria-label="Excluir questão ${i + 1}" class="btn-ghost-danger h-8 px-2.5 rounded-lg text-xs font-medium shrink-0">Excluir</button>`
                : '';

            let detailsBlock = '';
            if (isExpanded) {
                const correctLabel =
                    qType === QUESTION_TYPES.BOOLEAN
                        ? `${q.correct} · ${q.options?.[q.correct] || (q.correct === 'V' ? 'Verdadeiro' : 'Falso')}`
                        : `Alternativa ${q.correct}`;
                const optionsHtml = entries
                    .map(([letter, optVal]) => {
                        const isRight = q.correct === letter;
                        return `<div class="flex items-baseline gap-1.5 text-xs ${isRight ? 'text-[var(--success-text)] font-semibold' : 'text-secondary'}">
                            <span class="font-semibold shrink-0">${escapeHtml(letter)})</span>
                            <span class="break-words">${escapeHtml(optVal)}${isRight ? ' ✓' : ''}</span>
                        </div>`;
                    })
                    .join('');

                detailsBlock = `<div class="panel-subtle rounded-xl p-3.5 mt-2.5 space-y-2">
                    <p class="text-xs font-semibold text-brand">Gabarito: ${escapeHtml(correctLabel)}</p>
                    <div class="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        ${optionsHtml}
                    </div>
                </div>`;
            }

            return `<article class="py-4">
                <div class="flex flex-wrap sm:flex-nowrap items-start justify-between gap-3">
                    <div class="min-w-0 space-y-0.5">
                        <p class="text-xs text-muted">Questão ${i + 1} · ${scopeText} · ${typeText}</p>
                        <h3 class="text-[15px] font-semibold text-primary leading-snug break-words whitespace-pre-line">${escapeHtml(q.text)}</h3>
                    </div>
                    <div class="flex items-center gap-1.5 shrink-0">
                        ${detailsBtn}
                        ${deleteBtn}
                    </div>
                </div>
                ${detailsBlock}
            </article>`;
        })
        .join('');
}

async function addQuestion(e) {
    e.preventDefault();
    if (!gameData.selectedCollectionKey) return;

    const col = findMergedCollection(gameData.selectedCollectionKey);
    if (!col) return;

    captureComposerOptionInputs();
    const payloadInput =
        composerState.type === QUESTION_TYPES.BOOLEAN
            ? {
                  type: QUESTION_TYPES.BOOLEAN,
                  text: document.getElementById('q-text').value,
                  correct: composerState.correctBoolean,
              }
            : {
                  type: QUESTION_TYPES.MULTIPLE,
                  text: document.getElementById('q-text').value,
                  optionsList: composerState.options,
                  correct: document.getElementById('q-correct')?.value || composerState.correctMultiple,
              };

    const validation = validateQuestionInput(payloadInput);

    if (!validation.valid) {
        showBanner('question-bank-feedback', validation.error, 'warning');
        return;
    }

    const qData = validation.question;

    if (portalState.isAdmin && portalState.firebaseReady) {
        try {
            let targetGlobalId = col.globalId;
            if (!targetGlobalId) {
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
            showBanner('question-bank-feedback', 'Pergunta publicada no portal para todos os visitantes.', 'success');
            updateUI();
        } catch (error) {
            console.error('Erro ao publicar pergunta global:', error);
            showBanner('question-bank-feedback', 'Não foi possível publicar a pergunta global.', 'error');
        }
        return;
    }

    if (!Array.isArray(gameData.collections[col.name])) {
        gameData.collections[col.name] = [];
    }
    gameData.collections[col.name].push(qData);
    clearQuestionForm();
    saveToStorage();
    showBanner('question-bank-feedback', 'Pergunta salva localmente apenas neste computador.', 'info');
    updateUI();
}

function clearQuestionForm() {
    const qText = document.getElementById('q-text');
    if (qText) qText.value = '';
    composerState.options = composerState.options.map(() => '');
    renderComposerForm();
}

async function deleteQuestion(idx) {
    if (!gameData.selectedCollectionKey) return;
    const col = findMergedCollection(gameData.selectedCollectionKey);
    if (!col || !col.questions[idx]) return;

    const target = col.questions[idx];
    if (target.scope === 'global') {
        if (!portalState.isAdmin) {
            showBanner('question-bank-feedback', 'Apenas administradores podem excluir perguntas globais.', 'warning');
            return;
        }
        try {
            await deleteGlobalPortalQuestion(target.globalCollectionId, target.id);
            const globalCol = portalState.globalCollections.find((c) => c.id === target.globalCollectionId);
            if (globalCol) {
                globalCol.questions = globalCol.questions.filter((q) => q.id !== target.id);
            }
            showBanner('question-bank-feedback', 'Pergunta global removida do portal.', 'info');
            updateUI();
        } catch (error) {
            console.error('Erro ao excluir pergunta global:', error);
            showBanner('question-bank-feedback', 'Não foi possível excluir a pergunta global.', 'error');
        }
        return;
    }

    const localArr = gameData.collections[target.localCollectionName];
    if (Array.isArray(localArr)) {
        localArr.splice(target.localIndex, 1);
        saveToStorage();
        showBanner('question-bank-feedback', 'Pergunta local removida deste computador.', 'info');
        updateUI();
    }
}

function renderScoreboard() {
    const boardEl = document.getElementById('game-scoreboard');
    if (!boardEl) return;

    if (gameData.teams.length === 0) {
        boardEl.innerHTML = '';
        return;
    }

    const colClass =
        gameData.teams.length === 1
            ? 'grid-cols-1'
            : gameData.teams.length === 2
              ? 'grid-cols-1 sm:grid-cols-2'
              : 'grid-cols-1 sm:grid-cols-3';
    boardEl.className = `grid ${colClass} gap-3`;

    boardEl.innerHTML = gameData.teams
        .map((t, idx) => {
            const safeName = escapeHtml(t.name);
            const initials = getTeamInitials(t.name);
            const styleAttr = getTeamColorStyle(idx);
            const isActiveTurn = activeGame.isRunning && activeGame.currentTeamIdx === idx;

            return `<div style="${styleAttr}" class="score-chip ${isActiveTurn ? 'is-active' : ''} rounded-2xl px-4 py-3 flex items-center justify-between gap-3">
                <div class="flex items-center gap-3 min-w-0">
                    <span class="team-avatar h-9 w-9 rounded-xl font-heading font-extrabold text-xs tracking-wide inline-flex items-center justify-center shrink-0" aria-hidden="true">${initials}</span>
                    <div class="min-w-0">
                        <p class="font-semibold text-sm text-primary truncate">${safeName}</p>
                        <p class="text-xs ${isActiveTurn ? 'font-semibold' : 'text-muted'}" ${isActiveTurn ? 'style="color: var(--team-accent);"' : ''}>${isActiveTurn ? 'Sua vez' : 'Aguardando'}</p>
                    </div>
                </div>
                <div class="flex items-center gap-2 shrink-0">
                    <span class="font-heading text-2xl font-extrabold text-primary tabular-nums">${t.score}</span>
                    <div class="flex items-center gap-1">
                        <button type="button" onclick="updateManualScore(${idx}, -10)" aria-label="Remover 10 pontos de ${safeName}" class="btn-secondary h-7 w-7 rounded-lg text-xs font-semibold">-</button>
                        <button type="button" onclick="updateManualScore(${idx}, 10)" aria-label="Adicionar 10 pontos para ${safeName}" class="btn-secondary h-7 w-7 rounded-lg text-xs font-semibold text-brand">+</button>
                    </div>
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
    renderTeamsList();
    renderSetupPickers();
}

// ==========================================
// 5. LÓGICA DE JOGO E ARENA
// ==========================================
function setArenaStage(stage) {
    const setupEl = document.getElementById('game-setup-screen');
    const arenaEl = document.getElementById('game-arena-screen');
    const summaryEl = document.getElementById('game-summary-screen');

    setupEl?.classList.toggle('hidden', stage !== 'setup');
    arenaEl?.classList.toggle('hidden', stage !== 'playing');
    summaryEl?.classList.toggle('hidden', stage !== 'summary');
}

function startGame() {
    const key = setupSelection.collectionKey || document.getElementById('game-collection-select')?.value;
    const teamIdx = setupSelection.teamIdx !== '' ? setupSelection.teamIdx : document.getElementById('game-active-team')?.value;

    if (!key || teamIdx === '') {
        showSetupError('Selecione um caderno de questões e a equipe inicial antes de começar.');
        return;
    }

    const col = findMergedCollection(key);
    const questions = col ? col.questions : [];
    if (questions.length === 0) {
        showSetupError('A coleção selecionada ainda não possui perguntas. Adicione questões no Banco de Questões.');
        return;
    }

    showSetupError('');
    initAudio();
    warmUpApiServer();
    activeGame.isRunning = true;
    activeGame.collectionKey = key;
    activeGame.totalQuestions = questions.length;
    activeGame.questionNumber = 0;
    activeGame.remainingQuestions = [...questions];

    setArenaStage('playing');
    drawQuestion(parseInt(teamIdx, 10));
}

function replayCurrentCollection() {
    if (activeGame.collectionKey) {
        setupSelection.collectionKey = activeGame.collectionKey;
    }
    if (setupSelection.teamIdx === '' && gameData.teams.length > 0) {
        setupSelection.teamIdx = '0';
    }
    startGame();
}

function encerrarPartida() {
    stopTimer();
    clearInterval(typingInterval);
    activeGame.isRunning = false;
    activeGame.currentQuestion = null;
    activeGame.currentTeamIdx = -1;
    setArenaStage('setup');
    renderSetupPickers();
    renderScoreboard();
}

function renderRoundSummary() {
    stopTimer();
    clearInterval(typingInterval);
    activeGame.isRunning = false;
    activeGame.currentQuestion = null;

    const summary = computeMatchSummary(gameData.teams);
    const headlineEl = document.getElementById('summary-headline');
    const subtitleEl = document.getElementById('summary-subtitle');
    const standingsEl = document.getElementById('summary-standings');

    if (summary.standings.length === 0) {
        if (headlineEl) headlineEl.textContent = 'Rodada encerrada';
        if (subtitleEl) subtitleEl.textContent = 'Todas as questões deste caderno foram concluídas.';
        if (standingsEl) standingsEl.innerHTML = '';
    } else if (summary.isTie) {
        const names = summary.winners.map((w) => w.name).join(' e ');
        if (headlineEl) headlineEl.textContent = `Empate na liderança: ${names}`;
        if (subtitleEl) subtitleEl.textContent = `Placar igualado em ${summary.topScore} pontos após ${activeGame.totalQuestions} questões.`;
    } else {
        const winner = summary.winners[0];
        if (headlineEl) headlineEl.textContent = `${winner.name} vence a rodada`;
        if (subtitleEl) subtitleEl.textContent = `Liderança com ${winner.score} pontos após ${activeGame.totalQuestions} questões.`;
    }

    if (standingsEl) {
        standingsEl.innerHTML = summary.standings
            .map((team, idx) => {
                const pos = `${idx + 1}º`;
                const isLead = team.score === summary.topScore && summary.topScore > 0;
                const teamIndex = gameData.teams.findIndex((t) => t.name === team.name);
                const styleAttr = getTeamColorStyle(teamIndex >= 0 ? teamIndex : idx);
                const initials = getTeamInitials(team.name);
                return `<div style="${styleAttr}" class="${isLead ? 'podium-first' : 'panel-subtle'} rounded-2xl px-4 py-3.5 flex items-center justify-between gap-4">
                    <div class="flex items-center gap-3 min-w-0">
                        <span class="text-sm font-heading font-extrabold ${isLead ? 'text-brand' : 'text-muted'} w-6">${pos}</span>
                        <span class="team-avatar h-8 w-8 rounded-lg font-heading font-extrabold text-xs inline-flex items-center justify-center shrink-0" aria-hidden="true">${initials}</span>
                        <span class="font-semibold text-primary truncate">${escapeHtml(team.name)}</span>
                        ${isLead ? `<span class="text-xs font-semibold text-brand whitespace-nowrap">· Líder</span>` : ''}
                    </div>
                    <span class="font-heading text-xl font-extrabold text-primary tabular-nums shrink-0">${team.score} pts</span>
                </div>`;
            })
            .join('');
    }

    setArenaStage('summary');
    renderScoreboard();
}

function updateTimerButtonUI(running) {
    const labelEl = document.getElementById('btn-timer-label');
    const iconEl = document.getElementById('btn-timer-icon');
    if (labelEl) labelEl.textContent = running ? 'Pausar tempo' : 'Iniciar tempo';
    if (iconEl) {
        iconEl.innerHTML = running
            ? '<rect x="6" y="4" width="4" height="16"/><rect x="14" y="4" width="4" height="16"/>'
            : '<polygon points="6 4 20 12 6 20 6 4"/>';
    }
}

function stopTimer() {
    clearInterval(timerInterval);
    timerInterval = null;
    timerRunning = false;
    updateTimerButtonUI(false);
}

function drawQuestion(teamIdx) {
    stopTimer();
    clearInterval(typingInterval);
    aiRequestToken += 1;
    lastFailedAiAction = null;
    document.getElementById('ai-feedback-box')?.classList.add('hidden');
    document.getElementById('btn-ai-retry')?.classList.add('hidden');

    if (activeGame.remainingQuestions.length === 0) {
        renderRoundSummary();
        return;
    }

    activeGame.currentTeamIdx = getNextTeamIndex(activeGame.currentTeamIdx, gameData.teams.length, teamIdx);
    const activeTeam = gameData.teams[activeGame.currentTeamIdx];
    document.getElementById('game-current-team-display').innerText = activeTeam ? `Vez de ${activeTeam.name}` : 'Equipe';
    const turnAvatar = document.getElementById('game-current-team-avatar');
    if (turnAvatar && activeTeam) {
        turnAvatar.textContent = getTeamInitials(activeTeam.name);
        turnAvatar.setAttribute('style', getTeamColorStyle(activeGame.currentTeamIdx));
    }

    const drawn = drawRandomQuestion(activeGame.remainingQuestions);
    activeGame.currentQuestion = drawn.question;
    activeGame.remainingQuestions = drawn.remaining;
    activeGame.questionNumber += 1;
    activeGame.revealed = false;

    document.getElementById('game-questions-counter').innerText =
        `Questão ${activeGame.questionNumber} de ${activeGame.totalQuestions}`;
    const qTextEl = document.getElementById('game-question-text');
    if (qTextEl) {
        const qText = activeGame.currentQuestion.text || '';
        const isLongStatement = qText.length > 260;
        qTextEl.className = isLongStatement
            ? 'font-sans text-base sm:text-lg font-semibold text-primary leading-relaxed break-words whitespace-pre-line'
            : 'font-heading text-2xl sm:text-[30px] font-bold text-primary leading-snug tracking-tight break-words whitespace-pre-line [text-wrap:balance]';
        qTextEl.textContent = qText;
    }

    const oracleBtn = document.getElementById('btn-oraculo');
    if (oracleBtn) oracleBtn.disabled = false;

    const qType = getQuestionType(activeGame.currentQuestion);
    const entries = getQuestionOptionEntries(activeGame.currentQuestion);
    const optionsContainer = document.getElementById('game-options-container');
    if (optionsContainer) {
        const useTwoCols = qType === QUESTION_TYPES.BOOLEAN || entries.length >= 5;
        optionsContainer.className = useTwoCols
            ? 'grid grid-cols-1 sm:grid-cols-2 gap-3'
            : 'space-y-3';
        optionsContainer.innerHTML = entries
            .map(
                ([l, label]) => `
        <button type="button" onclick="verificarResposta('${l}')" id="opt-btn-${l}" class="option-card w-full text-left px-4 py-4 rounded-xl flex items-center justify-between gap-4">
            <span class="flex items-center gap-3.5 min-w-0">
                <span class="option-letter h-9 w-9 rounded-lg font-heading text-sm font-bold inline-flex items-center justify-center shrink-0">${escapeHtml(l)}</span>
                <span class="text-sm sm:text-base font-medium leading-snug break-words">${escapeHtml(label)}</span>
            </span>
            <span id="opt-state-${l}" class="text-xs font-semibold whitespace-nowrap shrink-0"></span>
        </button>
    `,
            )
            .join('');
    }

    timeLeft = appSettings.roundDuration;
    updateTimerVisual();
    renderScoreboard();
}

function toggleCountdown() {
    if (activeGame.revealed || !activeGame.currentQuestion) return;
    if (timerRunning) {
        stopTimer();
        const stateEl = document.getElementById('timer-state-label');
        if (stateEl) stateEl.textContent = 'Pausado';
        return;
    }
    startCountdown();
}

function startCountdown() {
    if (activeGame.revealed || !activeGame.currentQuestion) return;
    stopTimer();
    timerRunning = true;
    updateTimerButtonUI(true);
    updateTimerVisual();

    timerInterval = setInterval(() => {
        timeLeft--;
        updateTimerVisual();
        if (timeLeft <= 5 && timeLeft > 0) soundTick();
        if (timeLeft <= 0) {
            stopTimer();
            document.getElementById('game-timer').innerText = '00';
            document.getElementById('timer-state-label').innerText = 'Esgotado';
            soundError();
            penalizarEquipe();
            revelarGabarito();
            document.getElementById('game-question-text').innerText = 'Tempo esgotado nesta questão.';
        }
    }, 1000);
}

function updateTimerVisual() {
    const t = document.getElementById('game-timer');
    const stateEl = document.getElementById('timer-state-label');
    const bar = document.getElementById('timer-progress-bar');
    if (!t) return;

    t.innerText = Math.max(0, timeLeft).toString().padStart(2, '0');
    const ratio = Math.max(0, Math.min(1, timeLeft / appSettings.roundDuration));
    if (bar) {
        bar.style.transform = `scaleX(${ratio})`;
        bar.classList.remove('is-warn', 'is-danger');
    }

    if (timeLeft <= 5) {
        t.className = 'text-2xl sm:text-3xl font-mono font-semibold text-[var(--danger)]';
        if (bar) bar.classList.add('is-danger');
        if (stateEl) stateEl.textContent = timeLeft === 0 ? 'Esgotado' : 'Últimos segundos';
    } else if (timeLeft <= Math.ceil(appSettings.roundDuration / 2)) {
        t.className = 'text-2xl sm:text-3xl font-mono font-semibold text-[var(--hint-text)]';
        if (bar) bar.classList.add('is-warn');
        if (stateEl) stateEl.textContent = timerRunning ? 'Contando' : 'Pronto';
    } else {
        t.className = 'text-2xl sm:text-3xl font-mono font-semibold text-primary';
        if (stateEl) stateEl.textContent = timerRunning ? 'Contando' : 'Pronto';
    }
}

// ==========================================
// 6. JULGAMENTO DE RESPOSTAS
// ==========================================
function verificarResposta(letraEscolhida) {
    if (activeGame.revealed || !activeGame.currentQuestion) return;
    stopTimer();
    activeGame.revealed = true;

    const oracleBtn = document.getElementById('btn-oraculo');
    if (oracleBtn) oracleBtn.disabled = true;

    const q = activeGame.currentQuestion;
    const team = gameData.teams[activeGame.currentTeamIdx];
    const result = evaluateAnswer(q, letraEscolhida);

    if (team) {
        team.score = applyScoreDelta(team.score, result.scoreDelta);
    }

    const chosenBtn = document.getElementById(`opt-btn-${letraEscolhida}`);
    const chosenState = document.getElementById(`opt-state-${letraEscolhida}`);

    if (result.isCorrect) {
        soundSuccess();
        if (chosenBtn) chosenBtn.classList.add('is-correct');
        if (chosenState) {
            chosenState.textContent = '✓ Correta (+10)';
            chosenState.className = 'text-xs font-semibold text-[var(--success-text)] whitespace-nowrap shrink-0';
        }
        revelarGabarito(letraEscolhida);
    } else {
        soundError();
        if (chosenBtn) chosenBtn.classList.add('is-wrong');
        if (chosenState) {
            chosenState.textContent = '✕ Incorreta (-5)';
            chosenState.className = 'text-xs font-semibold text-[var(--danger-text)] whitespace-nowrap shrink-0';
        }
        revelarGabarito(letraEscolhida);
        explicarErroComIA(letraEscolhida);
    }

    Object.keys(q.options).forEach((l) => {
        const btn = document.getElementById(`opt-btn-${l}`);
        if (!btn) return;
        btn.disabled = true;
        if (l !== q.correct && l !== letraEscolhida) {
            btn.classList.add('is-muted');
        }
    });

    saveToStorage();
    renderScoreboard();
    renderTeamsList();
    renderSetupPickers();
}

function penalizarEquipe() {
    activeGame.revealed = true;
    const oracleBtn = document.getElementById('btn-oraculo');
    if (oracleBtn) oracleBtn.disabled = true;

    const team = gameData.teams[activeGame.currentTeamIdx];
    if (team) {
        team.score = applyScoreDelta(team.score, SCORE_RULES.TIMEOUT);
    }
    saveToStorage();
    renderScoreboard();
    renderTeamsList();
    renderSetupPickers();
}

function revelarGabarito(alreadyMarkedLetter = null) {
    if (!activeGame.currentQuestion) return;
    const correctLetter = activeGame.currentQuestion.correct;
    const btn = document.getElementById(`opt-btn-${correctLetter}`);
    const state = document.getElementById(`opt-state-${correctLetter}`);
    if (btn) {
        btn.classList.add('is-correct');
    }
    if (state && alreadyMarkedLetter !== correctLetter) {
        state.textContent = '✓ Resposta certa';
        state.className = 'text-xs font-semibold text-[var(--success-text)] whitespace-nowrap shrink-0';
    }
}

// ==========================================
// 7. INTEGRAÇÃO COM GOOGLE GEMINI API (Resiliente + Cache Offline)
// ==========================================
function delayMs(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
}

async function requestGeminiText(prompt, options = {}) {
    const maxAttempts = options.maxAttempts ?? 3;
    const timeoutMs = options.timeoutMs ?? 25000;
    const onRetry = typeof options.onRetry === 'function' ? options.onRetry : null;

    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const offlineErr = new Error('Sem conexão com a internet no momento.');
        offlineErr.isNetwork = true;
        throw offlineErr;
    }

    const apiUrl = resolveGeminiApiUrl(window.location.hostname);
    const isSameOrigin = apiUrl.startsWith('/');
    let lastError = null;

    for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
        const controller = new AbortController();
        const timerId = setTimeout(() => controller.abort(), timeoutMs);

        try {
            const response = await fetch(apiUrl, {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                credentials: isSameOrigin ? 'same-origin' : 'omit',
                body: JSON.stringify({ prompt }),
                signal: controller.signal,
            });
            clearTimeout(timerId);

            const contentType = response.headers.get('content-type') || '';
            const isJson = contentType.toLowerCase().includes('application/json');
            const data = isJson ? await response.json().catch(() => null) : null;

            if (!response.ok) {
                const err = new Error(data?.error || `Erro ${response.status} ao consultar o Oráculo.`);
                err.status = response.status;
                err.retryable = data?.retryable !== false && isRetryableHttpStatus(response.status);
                err.retryAfterSeconds = Number(data?.retryAfterSeconds) || 0;
                throw err;
            }

            if (!isJson || !data) {
                const nonJsonErr = new Error('Resposta inesperada do servidor.');
                nonJsonErr.code = 'NON_JSON_RESPONSE';
                throw nonJsonErr;
            }

            const text = typeof data.text === 'string' ? data.text.trim() : '';
            if (!text) {
                const emptyErr = new Error('O Oráculo não conseguiu gerar uma resposta clara.');
                emptyErr.code = 'EMPTY_RESPONSE';
                throw emptyErr;
            }
            return text;
        } catch (error) {
            clearTimeout(timerId);
            const classified = classifyGeminiClientError(error);
            lastError = new Error(classified.message);
            lastError.status = error?.status;
            lastError.code = error?.code;
            lastError.retryAfterSeconds = error?.retryAfterSeconds || 0;

            if (attempt < maxAttempts && classified.retryable && error?.status !== 429) {
                if (onRetry) onRetry(attempt + 1, maxAttempts);
                await delayMs(900 * attempt);
                continue;
            }
            throw lastError;
        }
    }

    throw lastError || new Error('Falha de conexão com a IA.');
}

async function requestGeminiBatch(items, { timeoutMs = 45000 } = {}) {
    if (typeof navigator !== 'undefined' && navigator.onLine === false) {
        const offlineErr = new Error('Sem conexão com a internet no momento.');
        offlineErr.isNetwork = true;
        throw offlineErr;
    }

    const batchUrl = resolveGeminiBatchApiUrl(window.location.hostname);
    const isSameOrigin = batchUrl.startsWith('/');
    const controller = new AbortController();
    const timerId = setTimeout(() => controller.abort(), timeoutMs);

    try {
        const response = await fetch(batchUrl, {
            method: 'POST',
            headers: { 'Content-Type': 'application/json' },
            credentials: isSameOrigin ? 'same-origin' : 'omit',
            body: JSON.stringify({ items }),
            signal: controller.signal,
        });
        clearTimeout(timerId);

        const contentType = response.headers.get('content-type') || '';
        const isJson = contentType.toLowerCase().includes('application/json');
        const data = isJson ? await response.json().catch(() => null) : null;

        if (!response.ok) {
            const err = new Error(data?.error || `Erro ${response.status} ao preparar lote de IA.`);
            err.status = response.status;
            err.retryable = data?.retryable !== false && isRetryableHttpStatus(response.status);
            err.retryAfterSeconds = Number(data?.retryAfterSeconds) || 0;
            throw err;
        }

        if (!isJson || !Array.isArray(data?.results)) {
            const nonJsonErr = new Error('Resposta inesperada no lote da IA.');
            nonJsonErr.code = 'NON_JSON_RESPONSE';
            throw nonJsonErr;
        }
        return data.results;
    } catch (error) {
        clearTimeout(timerId);
        const classified = classifyGeminiClientError(error);
        const wrapped = new Error(classified.message);
        wrapped.status = error?.status;
        wrapped.code = error?.code;
        wrapped.retryable = classified.retryable;
        wrapped.retryAfterSeconds = error?.retryAfterSeconds || 0;
        throw wrapped;
    }
}

function renderAiFeedback(titleText, text, { animate = false, showRetry = false } = {}) {
    const box = document.getElementById('ai-feedback-box');
    const titleEl = document.getElementById('ai-feedback-title');
    const textBox = document.getElementById('ai-feedback-text');
    const retryBtn = document.getElementById('btn-ai-retry');

    clearInterval(typingInterval);
    if (titleEl) titleEl.textContent = titleText;
    if (retryBtn) retryBtn.classList.toggle('hidden', !showRetry);
    box?.classList.remove('hidden');

    if (!textBox) return;
    if (!animate) {
        textBox.textContent = text;
        return;
    }

    textBox.textContent = '';
    let i = 0;
    typingInterval = setInterval(() => {
        i += 1;
        textBox.textContent = text.slice(0, i);
        if (i >= text.length) clearInterval(typingInterval);
    }, 14);
}

function retryLastAiRequest() {
    if (typeof lastFailedAiAction === 'function') {
        const fn = lastFailedAiAction;
        lastFailedAiAction = null;
        fn();
    }
}

function applyOraclePenalty() {
    const team = gameData.teams[activeGame.currentTeamIdx];
    if (team) {
        team.score = applyScoreDelta(team.score, SCORE_RULES.ORACLE);
    }
    saveToStorage();
    renderScoreboard();
    renderTeamsList();
    renderSetupPickers();
}

async function usarOraculo() {
    if (activeGame.revealed || !activeGame.currentQuestion) return;

    const q = activeGame.currentQuestion;
    const oracleBtn = document.getElementById('btn-oraculo');
    const cacheKey = getAiCacheKey(q, 'oracle');
    const cachedHint = aiCache[cacheKey];

    stopTimer();
    soundMagic();
    lastFailedAiAction = null;

    if (cachedHint) {
        if (oracleBtn) oracleBtn.disabled = true;
        applyOraclePenalty();
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        renderAiFeedback(isOffline ? 'Dica do Oráculo · Offline' : 'Dica do Oráculo', cachedHint, {
            animate: true,
            showRetry: false,
        });
        return;
    }

    const token = ++aiRequestToken;
    if (oracleBtn) oracleBtn.disabled = true;
    renderAiFeedback('Dica do Oráculo', 'Consultando o Oráculo...', { animate: false, showRetry: false });

    try {
        const prompt = buildOraclePrompt(q);
        const text = await requestGeminiText(prompt, {
            maxAttempts: 3,
            timeoutMs: 25000,
            onRetry: (nextAttempt, total) => {
                if (token !== aiRequestToken) return;
                renderAiFeedback(
                    'Dica do Oráculo',
                    `Rede lenta ou instável — tentando novamente (${nextAttempt}/${total})...`,
                    { animate: false, showRetry: false },
                );
            },
        });
        if (token !== aiRequestToken) return;

        aiCache[cacheKey] = text;
        saveAiCache();
        applyOraclePenalty();
        renderAiFeedback('Dica do Oráculo', text, { animate: true, showRetry: false });
    } catch (error) {
        if (token !== aiRequestToken) return;
        console.warn('Oráculo indisponível:', error?.message || error);
        if (oracleBtn && !activeGame.revealed) oracleBtn.disabled = false;
        lastFailedAiAction = () => usarOraculo();
        renderAiFeedback(
            'Dica do Oráculo indisponível',
            `${error.message || 'Falha de conexão com a IA.'} (Nenhum ponto foi descontado.)`,
            { animate: false, showRetry: true },
        );
    }
}

async function explicarErroComIA(letraErrada) {
    if (!activeGame.currentQuestion) return;

    const q = activeGame.currentQuestion;
    const wrongKey = getAiCacheKey(q, 'explain_wrong', letraErrada);
    const generalKey = getAiCacheKey(q, 'explain_general');
    const cachedSpecific = aiCache[wrongKey];
    const cachedGeneral = aiCache[generalKey];

    lastFailedAiAction = null;

    if (cachedSpecific) {
        const isOffline = typeof navigator !== 'undefined' && navigator.onLine === false;
        renderAiFeedback(isOffline ? 'Explicação da IA · Offline' : 'Explicação da IA', cachedSpecific, {
            animate: true,
            showRetry: false,
        });
        return;
    }

    if (typeof navigator !== 'undefined' && navigator.onLine === false && cachedGeneral) {
        renderAiFeedback('Explicação da IA · Offline', cachedGeneral, { animate: true, showRetry: false });
        return;
    }

    const token = ++aiRequestToken;
    renderAiFeedback('Explicação da IA', 'Gerando explicação...', { animate: false, showRetry: false });

    try {
        const prompt = buildErrorExplanationPrompt(q, letraErrada);
        const text = await requestGeminiText(prompt, {
            maxAttempts: cachedGeneral ? 2 : 3,
            timeoutMs: cachedGeneral ? 10000 : 25000,
            onRetry: (nextAttempt, total) => {
                if (token !== aiRequestToken) return;
                renderAiFeedback(
                    'Explicação da IA',
                    `Conexão instável — tentando novamente (${nextAttempt}/${total})...`,
                    { animate: false, showRetry: false },
                );
            },
        });
        if (token !== aiRequestToken) return;

        aiCache[wrongKey] = text;
        saveAiCache();
        renderAiFeedback('Explicação da IA', text, { animate: true, showRetry: false });
    } catch (error) {
        if (token !== aiRequestToken) return;
        console.warn('Explicação da IA indisponível:', error?.message || error);
        if (cachedGeneral) {
            renderAiFeedback('Explicação da IA · Offline', cachedGeneral, { animate: true, showRetry: false });
            return;
        }
        lastFailedAiAction = () => explicarErroComIA(letraErrada);
        renderAiFeedback('Explicação da IA indisponível', error.message || 'Falha de conexão com a IA.', {
            animate: false,
            showRetry: true,
        });
    }
}

function cancelOfflineAiPrep() {
    if (!offlinePrepState.running) return;
    offlinePrepState.cancelRequested = true;
    renderQuestionsPool();
}

async function waitOfflineCooldown(seconds, colName) {
    const totalSecs = Math.max(5, Math.min(65, Math.ceil(seconds || 20)));
    for (let left = totalSecs; left > 0; left -= 1) {
        if (offlinePrepState.cancelRequested) return false;
        offlinePrepState.cooldownSeconds = left;
        renderQuestionsPool();
        showBanner(
            'question-bank-feedback',
            `Limite por minuto da IA atingido — retomando "${colName}" automaticamente em ${left}s (${offlinePrepState.done}/${offlinePrepState.total} salvas)...`,
            'info',
        );
        await delayMs(1000);
    }
    offlinePrepState.cooldownSeconds = 0;
    renderQuestionsPool();
    return !offlinePrepState.cancelRequested;
}

async function prepareCollectionOfflineAi() {
    if (offlinePrepState.running || !gameData.selectedCollectionKey) return;
    const col = findMergedCollection(gameData.selectedCollectionKey);
    if (!col || col.questions.length === 0) return;

    const initialCoverage = countCollectionOfflineAiCoverage(col.questions, aiCache);
    if (initialCoverage.ready === initialCoverage.total) {
        showBanner(
            'question-bank-feedback',
            `Todas as ${initialCoverage.total} questões de "${col.name}" já estão com dicas e explicações da IA salvas para uso offline.`,
            'success',
        );
        return;
    }

    offlinePrepState = {
        running: true,
        cancelRequested: false,
        collectionKey: col.key,
        done: initialCoverage.ready,
        total: col.questions.length,
        cooldownSeconds: 0,
    };
    renderQuestionsPool();

    const pendingEntries = col.questions
        .map((q, idx) => ({
            id: `q_${idx}`,
            question: q,
            oracleKey: getAiCacheKey(q, 'oracle'),
            explainKey: getAiCacheKey(q, 'explain_general'),
        }))
        .filter((entry) => !aiCache[entry.oracleKey] || !aiCache[entry.explainKey]);

    const batches = chunkArray(pendingEntries, OFFLINE_BATCH_SIZE);
    const MAX_COOLDOWN_WAITS = 6;
    let cooldownWaitsUsed = 0;
    let useSingleFallback = false;

    showBanner(
        'question-bank-feedback',
        `Preparando IA em lotes econômicos para "${col.name}" (${offlinePrepState.done}/${offlinePrepState.total})...`,
        'info',
    );

    try {
        for (let bIdx = 0; bIdx < batches.length; bIdx += 1) {
            if (offlinePrepState.cancelRequested) break;
            const batch = batches[bIdx];

            if (!useSingleFallback) {
                let batchCompleted = false;
                while (!batchCompleted && !offlinePrepState.cancelRequested) {
                    const payloadItems = batch.map((entry) => ({
                        id: entry.id,
                        type: getQuestionType(entry.question),
                        text: entry.question.text,
                        options: entry.question.options,
                        correct: entry.question.correct,
                    }));

                    try {
                        const results = await requestGeminiBatch(payloadItems, { timeoutMs: 45000 });
                        const byId = new Map(results.map((r) => [r.id, r]));

                        for (const entry of batch) {
                            const resItem = byId.get(entry.id);
                            if (resItem?.oracleHint && !aiCache[entry.oracleKey]) {
                                aiCache[entry.oracleKey] = resItem.oracleHint;
                            }
                            if (resItem?.explanation && !aiCache[entry.explainKey]) {
                                aiCache[entry.explainKey] = resItem.explanation;
                            }
                        }
                        saveAiCache();
                        offlinePrepState.done = countCollectionOfflineAiCoverage(col.questions, aiCache).ready;
                        renderQuestionsPool();
                        showBanner(
                            'question-bank-feedback',
                            `Preparando IA em lotes para "${col.name}" (${offlinePrepState.done}/${offlinePrepState.total} salvas)...`,
                            'info',
                        );
                        batchCompleted = true;
                    } catch (error) {
                        // Older server without /api/gemini/batch -> switch cleanly to paced single calls
                        if (error?.status === 404) {
                            useSingleFallback = true;
                            break;
                        }
                        if (error?.status === 429 && cooldownWaitsUsed < MAX_COOLDOWN_WAITS) {
                            cooldownWaitsUsed += 1;
                            const waitSec = error.retryAfterSeconds || Math.min(20 + cooldownWaitsUsed * 8, 60);
                            const shouldContinue = await waitOfflineCooldown(waitSec, col.name);
                            if (!shouldContinue) break;
                            continue;
                        }
                        throw error;
                    }
                }

                if (!useSingleFallback && bIdx < batches.length - 1 && !offlinePrepState.cancelRequested) {
                    await delayMs(2800);
                }
            }

            // Fallback path: either /api/gemini/batch returned 404, or a specific item in the batch missed a field
            for (const entry of batch) {
                if (offlinePrepState.cancelRequested) break;
                const steps = [
                    { key: entry.oracleKey, prompt: buildOraclePrompt(entry.question) },
                    { key: entry.explainKey, prompt: buildGeneralExplanationPrompt(entry.question) },
                ];
                for (const step of steps) {
                    if (offlinePrepState.cancelRequested || aiCache[step.key]) continue;
                    let saved = false;
                    while (!saved && !offlinePrepState.cancelRequested) {
                        try {
                            const text = await requestGeminiText(step.prompt, {
                                maxAttempts: 2,
                                timeoutMs: 30000,
                            });
                            aiCache[step.key] = text;
                            saveAiCache();
                            saved = true;
                        } catch (error) {
                            if (error?.status === 429 && cooldownWaitsUsed < MAX_COOLDOWN_WAITS) {
                                cooldownWaitsUsed += 1;
                                const waitSec = error.retryAfterSeconds || Math.min(20 + cooldownWaitsUsed * 8, 60);
                                const shouldContinue = await waitOfflineCooldown(waitSec, col.name);
                                if (!shouldContinue) break;
                                continue;
                            }
                            throw error;
                        }
                    }
                    if (!offlinePrepState.cancelRequested) {
                        await delayMs(2200);
                    }
                }
                offlinePrepState.done = countCollectionOfflineAiCoverage(col.questions, aiCache).ready;
                renderQuestionsPool();
            }
        }

        const finalCoverage = countCollectionOfflineAiCoverage(col.questions, aiCache);
        if (offlinePrepState.cancelRequested) {
            showBanner(
                'question-bank-feedback',
                `Preparação pausada (${finalCoverage.ready}/${finalCoverage.total} salvas). Clique em "Preparar IA offline" depois para continuar de onde parou.`,
                'info',
            );
        } else if (finalCoverage.ready === finalCoverage.total) {
            showBanner(
                'question-bank-feedback',
                `IA offline pronta para todas as ${finalCoverage.total} questões de "${col.name}". Agora funciona na escola mesmo sem internet.`,
                'success',
            );
        } else {
            showBanner(
                'question-bank-feedback',
                `Preparação concluída parcialmente (${finalCoverage.ready}/${finalCoverage.total} salvas). Clique novamente para completar as restantes.`,
                'warning',
            );
        }
    } catch (error) {
        console.warn('Preparação offline da IA interrompida:', error?.message || error);
        const partial = countCollectionOfflineAiCoverage(col.questions, aiCache);
        const quotaHint =
            error?.status === 429
                ? ' A cota diária gratuita da chave Gemini pode ter se esgotado; aguarde a renovação ou selecione uma chave com faturamento em Settings > Secrets.'
                : '';
        showBanner(
            'question-bank-feedback',
            `Preparação pausada (${partial.ready}/${partial.total} já salvas — nada foi perdido): ${error.message || 'falha de conexão.'}${quotaHint}`,
            'warning',
        );
    } finally {
        offlinePrepState = {
            running: false,
            cancelRequested: false,
            collectionKey: '',
            done: 0,
            total: 0,
            cooldownSeconds: 0,
        };
        renderQuestionsPool();
    }
}

// ==========================================
// 8. PACOTE OFFLINE (EXPORTAR / IMPORTAR)
// ==========================================
function setOfflineBackupFeedback(message, isError = false) {
    const el = document.getElementById('offline-backup-feedback');
    if (!el) return;
    if (!message) {
        el.textContent = '';
        el.classList.add('hidden');
        return;
    }
    el.textContent = message;
    el.className = `text-xs leading-relaxed ${isError ? 'text-[var(--danger-text)]' : 'text-brand'}`;
    el.classList.remove('hidden');
}

function exportOfflineBackup() {
    const allCollections = {};
    for (const col of getMergedCollections()) {
        allCollections[col.name] = col.questions.map((q) => ({
            type: getQuestionType(q),
            text: q.text,
            options: q.options,
            correct: q.correct,
        }));
    }

    const payload = buildOfflineBackupPayload(allCollections, aiCache);
    const json = JSON.stringify(payload, null, 2);
    const blob = new Blob([json], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    const dateSlug = new Date().toISOString().slice(0, 10);
    a.href = url;
    a.download = `biomatch-offline-${dateSlug}.json`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);

    const cacheCount = Object.keys(payload.aiCache).length;
    const colCount = Object.keys(payload.collections).length;
    setOfflineBackupFeedback(`Pacote salvo: ${colCount} coleção(ões) e ${cacheCount} resposta(s) de IA offline.`);
}

function triggerOfflineImport() {
    const input = document.getElementById('offline-backup-file');
    if (!input) return;
    input.value = '';
    input.click();
}

async function handleOfflineBackupImport(event) {
    const file = event?.target?.files?.[0];
    if (!file) return;

    try {
        const text = await file.text();
        const parsed = JSON.parse(text);
        const merged = mergeOfflineBackupPayload(gameData.collections, aiCache, parsed);
        if (!merged.valid) {
            setOfflineBackupFeedback(merged.error || 'Arquivo de backup inválido.', true);
            return;
        }
        gameData.collections = merged.collections;
        aiCache = merged.aiCache;
        saveToStorage();
        saveAiCache();
        updateUI();
        setOfflineBackupFeedback(
            `Importado com sucesso: +${merged.stats.importedQuestions} questão(ões) e ${merged.stats.importedCacheEntries} resposta(s) de IA offline.`,
        );
    } catch {
        setOfflineBackupFeedback('Não foi possível ler este arquivo. Escolha um .json exportado pelo Bio-Match.', true);
    }
}

Object.assign(window, {
    switchTab,
    addTeam,
    removeTeam,
    addCollection,
    selectCollection,
    selectCollectionByIndex,
    deleteCollectionByIndex,
    toggleQuestionComposer,
    setComposerQuestionType,
    setComposerBooleanAnswer,
    addComposerOption,
    removeComposerOption,
    toggleQuestionDetails,
    toggleAllQuestionDetails,
    prepareCollectionOfflineAi,
    cancelOfflineAiPrep,
    addQuestion,
    deleteQuestion,
    updateManualScore,
    chooseSetupCollection,
    chooseSetupTeam,
    handleSetupSelectSync,
    updateSetupPreview,
    startGame,
    replayCurrentCollection,
    encerrarPartida,
    drawQuestion,
    startCountdown,
    toggleCountdown,
    verificarResposta,
    usarOraculo,
    retryLastAiRequest,
    handleAdminLogin,
    handleAdminLogout,
    refreshGlobalBank,
    openSettings,
    closeSettings,
    setTheme,
    setSoundEnabled,
    setRoundDuration,
    setTextScale,
    exportOfflineBackup,
    triggerOfflineImport,
    handleOfflineBackupImport,
    promptResetScores,
    cancelResetScores,
    confirmResetScores,
});

if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', initApp);
} else {
    initApp();
}