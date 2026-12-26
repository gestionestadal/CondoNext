import { createDocumentStore } from '@/lib/turso/document-store';
import { createSessionClient } from '@/lib/turso/session-client';
import { createFileStore } from '@/lib/turso/file-store';

export const db = createDocumentStore();
export const sessionClient = createSessionClient();
export const secondarySessionClient = createSessionClient({ name: 'condonext-secondary-session', __secondary: true });
export const auth = sessionClient;
export const secondaryAuth = secondarySessionClient;
export const fileStore = createFileStore();
