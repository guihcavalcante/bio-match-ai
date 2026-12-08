import { initializeApp } from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-app.js';
import {
    getAuth,
    GoogleAuthProvider,
    signInWithPopup,
    signOut,
    onAuthStateChanged,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-auth.js';
import {
    getFirestore,
    doc,
    collection,
    query,
    where,
    limit,
    getDoc,
    getDocFromServer,
    getDocs,
    setDoc,
    deleteDoc,
    serverTimestamp,
} from 'https://www.gstatic.com/firebasejs/11.6.0/firebase-firestore.js';
import {
    QUESTION_TYPES,
    MULTIPLE_OPTION_LETTERS,
    validateCollectionName,
    validateQuestionInput,
    generateSafeDocId,
} from './game-logic.js';

export const BOOTSTRAP_ADMIN_EMAILS = Object.freeze([
    'guiexeyt@gmail.com',
    'guihernandescavalcante@gmail.com',
]);

export const OperationType = Object.freeze({
    CREATE: 'create',
    UPDATE: 'update',
    DELETE: 'delete',
    LIST: 'list',
    GET: 'get',
    WRITE: 'write',
});

let app = null;
let db = null;
let auth = null;
let initialized = false;
let initError = null;

export function handleFirestoreError(error, operationType, path) {
    const errInfo = {
        error: error instanceof Error ? error.message : String(error),
        authInfo: {
            userId: auth?.currentUser?.uid ?? null,
            email: auth?.currentUser?.email ?? null,
            emailVerified: auth?.currentUser?.emailVerified ?? null,
            isAnonymous: auth?.currentUser?.isAnonymous ?? null,
            tenantId: auth?.currentUser?.tenantId ?? null,
            providerInfo:
                auth?.currentUser?.providerData?.map((provider) => ({
                    providerId: provider.providerId,
                    email: provider.email,
                })) || [],
        },
        operationType,
        path,
    };
    console.error('Firestore Error: ', JSON.stringify(errInfo));
    throw new Error(JSON.stringify(errInfo));
}

async function testConnection() {
    if (!db) return;
    try {
        await getDocFromServer(doc(db, 'test', 'connection'));
    } catch (error) {
        if (error instanceof Error && error.message.includes('the client is offline')) {
            console.error('Please check your Firebase configuration.');
        }
    }
}

export async function initFirebase(onAuthChangeCallback) {
    if (initialized) {
        return { ready: Boolean(db && auth), error: initError };
    }

    try {
        const res = await fetch('./firebase-applet-config.json', { cache: 'no-store' });
        if (!res.ok) {
            throw new Error(`Falha ao carregar firebase-applet-config.json (${res.status})`);
        }
        const firebaseConfig = await res.json();
        app = initializeApp(firebaseConfig);
        db = getFirestore(app, firebaseConfig.firestoreDatabaseId);
        auth = getAuth(app);
        initialized = true;

        testConnection();

        if (typeof onAuthChangeCallback === 'function') {
            onAuthStateChanged(auth, (user) => {
                onAuthChangeCallback(user);
            });
        }

        return { ready: true, error: null };
    } catch (error) {
        initError = error instanceof Error ? error.message : String(error);
        console.error('Firebase init failed:', initError);
        return { ready: false, error: initError };
    }
}

export async function signInAdminWithGoogle() {
    if (!auth) {
        throw new Error('Firebase não inicializado.');
    }
    const provider = new GoogleAuthProvider();
    provider.setCustomParameters({ prompt: 'select_account' });
    const credential = await signInWithPopup(auth, provider);
    return credential.user;
}

export async function signOutAdmin() {
    if (!auth) return;
    await signOut(auth);
}

export async function checkIsPortalAdmin(user) {
    if (!user || !user.emailVerified) {
        return false;
    }
    if (user.email && BOOTSTRAP_ADMIN_EMAILS.includes(user.email.toLowerCase())) {
        return true;
    }
    if (!db) return false;

    const adminPath = `admins/${user.uid}`;
    try {
        const snap = await getDoc(doc(db, 'admins', user.uid));
        return snap.exists() && snap.data()?.role === 'admin';
    } catch (error) {
        // Non-admins reading missing/denied docs simply return false
        const msg = error instanceof Error ? error.message : String(error);
        if (msg.includes('permission') || msg.includes('PERMISSION_DENIED')) {
            return false;
        }
        handleFirestoreError(error, OperationType.GET, adminPath);
    }
}

export async function fetchGlobalPortalCollections() {
    if (!db) return [];

    const collectionsPath = 'portalCollections';
    let colSnap;
    try {
        const q = query(
            collection(db, collectionsPath),
            where('visibility', '==', 'public'),
            limit(50),
        );
        colSnap = await getDocs(q);
    } catch (error) {
        handleFirestoreError(error, OperationType.LIST, collectionsPath);
    }

    const results = [];
    for (const colDoc of colSnap.docs) {
        const colData = colDoc.data();
        const questionsPath = `portalCollections/${colDoc.id}/questions`;
        let qSnap;
        try {
            const qQuery = query(
                collection(db, 'portalCollections', colDoc.id, 'questions'),
                where('visibility', '==', 'public'),
                limit(100),
            );
            qSnap = await getDocs(qQuery);
        } catch (error) {
            handleFirestoreError(error, OperationType.LIST, questionsPath);
        }

        const questions = qSnap.docs.map((qd) => {
            const d = qd.data();
            const isBoolean = d.type === QUESTION_TYPES.BOOLEAN || (typeof d.optionV === 'string' && !d.optionA);
            let options = {};
            if (isBoolean) {
                options = {
                    V: d.optionV || 'Verdadeiro',
                    F: d.optionF || 'Falso',
                };
            } else {
                for (const letter of MULTIPLE_OPTION_LETTERS) {
                    const field = `option${letter}`;
                    if (typeof d[field] === 'string' && d[field].trim().length > 0) {
                        options[letter] = d[field];
                    }
                }
            }
            return {
                id: qd.id,
                type: isBoolean ? QUESTION_TYPES.BOOLEAN : QUESTION_TYPES.MULTIPLE,
                text: d.text,
                options,
                correct: d.correct,
                scope: 'global',
            };
        });

        results.push({
            id: colDoc.id,
            name: colData.name,
            scope: 'global',
            questions,
        });
    }

    return results;
}

export async function createGlobalPortalCollection(rawName) {
    if (!db || !auth?.currentUser) {
        throw new Error('Faça login como administrador para criar coleções globais.');
    }
    const validation = validateCollectionName(rawName);
    if (!validation.valid) {
        throw new Error(validation.error);
    }

    const collectionId = generateSafeDocId('col');
    const path = `portalCollections/${collectionId}`;
    try {
        await setDoc(doc(db, 'portalCollections', collectionId), {
            name: validation.name,
            visibility: 'public',
            createdBy: auth.currentUser.uid,
            createdAt: serverTimestamp(),
        });
        return {
            id: collectionId,
            name: validation.name,
            scope: 'global',
            questions: [],
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
    }
}

export async function deleteGlobalPortalCollection(collectionId) {
    if (!db || !auth?.currentUser) {
        throw new Error('Faça login como administrador para excluir coleções globais.');
    }

    const questionsPath = `portalCollections/${collectionId}/questions`;
    try {
        const qQuery = query(
            collection(db, 'portalCollections', collectionId, 'questions'),
            where('visibility', '==', 'public'),
            limit(100),
        );
        const qSnap = await getDocs(qQuery);
        for (const qDoc of qSnap.docs) {
            await deleteDoc(doc(db, 'portalCollections', collectionId, 'questions', qDoc.id));
        }
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, questionsPath);
    }

    const colPath = `portalCollections/${collectionId}`;
    try {
        await deleteDoc(doc(db, 'portalCollections', collectionId));
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, colPath);
    }
}

export async function addGlobalPortalQuestion(collectionId, rawInput) {
    if (!db || !auth?.currentUser) {
        throw new Error('Faça login como administrador para publicar perguntas globais.');
    }
    const validation = validateQuestionInput(rawInput);
    if (!validation.valid) {
        throw new Error(validation.error);
    }

    const questionId = generateSafeDocId('q');
    const path = `portalCollections/${collectionId}/questions/${questionId}`;
    const q = validation.question;

    const payload = {
        collectionId,
        type: q.type,
        text: q.text,
        correct: q.correct,
        visibility: 'public',
        createdBy: auth.currentUser.uid,
        createdAt: serverTimestamp(),
    };

    if (q.type === QUESTION_TYPES.BOOLEAN) {
        payload.optionV = q.options.V;
        payload.optionF = q.options.F;
    } else {
        for (const letter of MULTIPLE_OPTION_LETTERS) {
            if (typeof q.options[letter] === 'string' && q.options[letter].trim().length > 0) {
                payload[`option${letter}`] = q.options[letter];
            }
        }
    }

    try {
        await setDoc(doc(db, 'portalCollections', collectionId, 'questions', questionId), payload);
        return {
            id: questionId,
            type: q.type,
            text: q.text,
            options: q.options,
            correct: q.correct,
            scope: 'global',
        };
    } catch (error) {
        handleFirestoreError(error, OperationType.CREATE, path);
    }
}

export async function deleteGlobalPortalQuestion(collectionId, questionId) {
    if (!db || !auth?.currentUser) {
        throw new Error('Faça login como administrador para excluir perguntas globais.');
    }
    const path = `portalCollections/${collectionId}/questions/${questionId}`;
    try {
        await deleteDoc(doc(db, 'portalCollections', collectionId, 'questions', questionId));
    } catch (error) {
        handleFirestoreError(error, OperationType.DELETE, path);
    }
}
