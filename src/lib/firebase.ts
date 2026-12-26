// Compatibilidad de imports heredados: Firestore/Auth/Storage se resuelven mediante los adaptadores Turso definidos en tsconfig.json.
import { getFirestore, type Firestore } from 'firebase/firestore';
import { getStorage, type FirebaseStorage } from 'firebase/storage';
import { getAuth, type Auth } from 'firebase/auth';

const app = Object.freeze({ name: 'efas-turso' });
const db: Firestore = getFirestore(app);
const auth: Auth = getAuth(app);
const storage: FirebaseStorage = getStorage(app);
// Kept for compatibility with legacy screens; account creation is server-authorized.
const secondaryAuth = Object.assign({}, getAuth({ name: 'efas-turso-secondary' }), { __secondary: true }) as Auth;

export { db, auth, storage, app, secondaryAuth };
