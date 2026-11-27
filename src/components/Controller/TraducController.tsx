import { useCallback, useEffect, useRef, useState } from 'react';
import {
    addDocuments,
    deleteDocumentFiles,
    getDocumentFile,
    loadDocuments,
    saveDocuments,
    saveOriginalFile,
    saveTranslatedFile,
    translatedFileName,
    type DocumentFileKind,
    type RejectedDocument,
    type TranslationDocument,
} from '../Model/TraducModel';
import { useChatsAiDocController } from './ChatsAiDocController';
import TraducView, { type TraducViewProps } from '../View/TraducView';

const delay = (milliseconds: number) => new Promise((resolve) => window.setTimeout(resolve, milliseconds));

async function responseError(response: Response): Promise<string> {
    try {
        const body = await response.json() as { error?: string };
        return body.error ?? `Error del servidor (${response.status}).`;
    } catch {
        return `Error del servidor (${response.status}).`;
    }
}

function TraducController() {
    const [documents, setDocuments] = useState<TranslationDocument[]>([]);
    const [rejectedDocuments, setRejectedDocuments] = useState<RejectedDocument[]>([]);
    const [sourceLanguage, setSourceLanguage] = useState('es');
    const [targetLanguage, setTargetLanguage] = useState('en');
    const [compress, setCompress] = useState(false);
    const [activeSection, setActiveSection] = useState<'translate' | 'text' | 'voice' | 'library' | 'chats'>('translate');
    const [storageError, setStorageError] = useState<string>();
    const { chatMessages, chatLoading, chatError, onSendChat, onClearChat } = useChatsAiDocController();
    const [plainText, setPlainText] = useState('');
    const [translatedText, setTranslatedText] = useState<string>();
    const [textLoading, setTextLoading] = useState(false);
    const [textError, setTextError] = useState<string>();
    const [readerDocument, setReaderDocument] = useState<{ document: TranslationDocument; file: Blob }>();
    const documentsRef = useRef<TranslationDocument[]>([]);
    const activeJobs = useRef(new Set<string>());

    const commitDocuments = useCallback((nextDocuments: TranslationDocument[]) => {
        documentsRef.current = nextDocuments;
        setDocuments(nextDocuments);
        try {
            saveDocuments(nextDocuments);
            setStorageError(undefined);
        } catch (error) {
            setStorageError(error instanceof Error ? error.message : 'No se pudo guardar la librería.');
        }
    }, []);

    const updateDocument = useCallback((id: string, update: (document: TranslationDocument) => TranslationDocument) => {
        commitDocuments(documentsRef.current.map((document) => document.id === id ? update(document) : document));
    }, [commitDocuments]);

    const pollTranslation = useCallback(async (id: string, remoteJob: NonNullable<TranslationDocument['remoteJob']>) => {
        if (activeJobs.current.has(id)) return;
        activeJobs.current.add(id);
        try {
            for (;;) {
                await delay(2500);
                const response = await fetch('/api/translate', {
                    method: 'POST',
                    headers: { 'Content-Type': 'application/json' },
                    body: JSON.stringify({ action: 'status', ...remoteJob }),
                });
                if (!response.ok) throw new Error(await responseError(response));

                const result = await response.json() as { status?: string; message?: string; error_message?: string };
                if (result.status === 'done') {
                    const downloadResponse = await fetch('/api/translate', {
                        method: 'POST',
                        headers: { 'Content-Type': 'application/json' },
                        body: JSON.stringify({ action: 'download', ...remoteJob }),
                    });
                    if (!downloadResponse.ok) throw new Error(await responseError(downloadResponse));
                    await saveTranslatedFile(id, await downloadResponse.blob());
                    updateDocument(id, (document) => ({ ...document, status: 'done', error: undefined }));
                    return;
                }
                if (result.status === 'error') {
                    throw new Error(result.message ?? result.error_message ?? 'DeepL no pudo traducir este documento.');
                }
                if (!['queued', 'translating'].includes(result.status ?? '')) {
                    throw new Error(`DeepL devolvió un estado inesperado: ${result.status ?? 'vacío'}.`);
                }
            }
        } catch (error) {
            updateDocument(id, (document) => ({
                ...document,
                status: 'error',
                error: error instanceof Error ? error.message : 'Error inesperado al traducir.',
            }));
        } finally {
            activeJobs.current.delete(id);
        }
    }, [updateDocument]);

    useEffect(() => {
        try {
            const restored = loadDocuments().map((document) =>
                document.status === 'processing' && !document.remoteJob
                    ? { ...document, status: 'queued' as const }
                    : document,
            );
            documentsRef.current = restored;
            setDocuments(restored);
            saveDocuments(restored);
            for (const document of restored) {
                if (document.status === 'processing' && document.remoteJob) {
                    void pollTranslation(document.id, document.remoteJob);
                }
            }
        } catch (error) {
            setStorageError(error instanceof Error ? error.message : 'No se pudo recuperar la librería local.');
        }
    }, [pollTranslation]);

    const handleFilesSelected: TraducViewProps['onFilesSelected'] = async (files) => {
        const result = addDocuments(files, documentsRef.current, sourceLanguage, targetLanguage, compress);
        const saved: TranslationDocument[] = [];
        const rejected = [...result.rejected];

        for (const item of result.accepted) {
            try {
                await saveOriginalFile(item.document.id, item.file);
                saved.push(item.document);
            } catch (error) {
                rejected.push({
                    name: item.file.name,
                    reason: error instanceof Error ? error.message : 'No se pudo guardar el archivo en este dispositivo.',
                });
            }
        }
        if (saved.length > 0) commitDocuments([...documentsRef.current, ...saved]);
        setRejectedDocuments(rejected);
    };

    const handleStartTranslation = async (id: string) => {
        const document = documentsRef.current.find((item) => item.id === id);
        if (!document || activeJobs.current.has(id)) return;

        updateDocument(id, (item) => ({ ...item, status: 'processing', error: undefined }));
        try {
            const original = await getDocumentFile(id, 'original');
            if (!original) throw new Error('No se encontró el documento original en el almacenamiento local.');

            const form = new FormData();
            form.set('file', original, document.name);
            form.set('source_lang', document.sourceLanguage);
            form.set('target_lang', document.targetLanguage);
            const response = await fetch('/api/translate', { method: 'POST', body: form });
            if (!response.ok) throw new Error(await responseError(response));

            const remoteJob = await response.json() as { documentId: string; documentKey: string };
            updateDocument(id, (item) => ({ ...item, remoteJob }));
            void pollTranslation(id, remoteJob);
        } catch (error) {
            updateDocument(id, (item) => ({
                ...item,
                status: 'error',
                error: error instanceof Error ? error.message : 'No se pudo iniciar la traducción.',
            }));
        }
    };

    const handleTranslateText = async () => {
        if (textLoading) return;
        if (!plainText.trim()) {
            setTextError('Escribe el texto que quieres traducir.');
            return;
        }
        if (plainText.length > 30_000) {
            setTextError('El texto supera el máximo de 30.000 caracteres.');
            return;
        }

        setTextLoading(true);
        setTextError(undefined);
        setTranslatedText(undefined);
        try {
            const response = await fetch('/api/translate', {
                method: 'POST',
                headers: { 'Content-Type': 'application/json' },
                body: JSON.stringify({
                    action: 'text',
                    text: plainText,
                    source_lang: sourceLanguage,
                    target_lang: targetLanguage,
                }),
            });
            if (!response.ok) throw new Error(await responseError(response));
            const result = await response.json() as { translation?: string };
            if (!result.translation) throw new Error('DeepL devolvió una traducción vacía.');
            setTranslatedText(result.translation);
        } catch (error) {
            setTextError(error instanceof Error ? error.message : 'No se pudo traducir el texto.');
        } finally {
            setTextLoading(false);
        }
    };

    const handleDownload = async (id: string, kind: DocumentFileKind) => {
        const document = documentsRef.current.find((item) => item.id === id);
        if (!document) return;
        try {
            const blob = await getDocumentFile(id, kind);
            if (!blob) throw new Error('El archivo no está disponible en el almacenamiento local.');
            const filename = kind === 'original'
                ? document.name
                : translatedFileName(document.name, document.targetLanguage);
            const url = URL.createObjectURL(blob);
            const link = window.document.createElement('a');
            link.href = url;
            link.download = filename;
            link.click();
            window.setTimeout(() => URL.revokeObjectURL(url), 1000);
        } catch (error) {
            setStorageError(error instanceof Error ? error.message : 'No se pudo descargar el documento.');
        }
    };

    const handleOpenDocument = async (id: string) => {
        const document = documentsRef.current.find((item) => item.id === id);
        if (!document) return;
        try {
            const file = await getDocumentFile(id, 'original');
            if (!file) throw new Error('No se encontró el documento en el almacenamiento local.');
            setReaderDocument({ document, file });
            setStorageError(undefined);
        } catch (error) {
            setStorageError(error instanceof Error ? error.message : 'No se pudo abrir el documento.');
        }
    };

    const handleCloseReader = useCallback(() => setReaderDocument(undefined), []);

    const handleRemoveDocument = async (id: string) => {
        try {
            await deleteDocumentFiles(id);
            commitDocuments(documentsRef.current.filter((document) => document.id !== id));
        } catch (error) {
            setStorageError(error instanceof Error ? error.message : 'No se pudo quitar el documento.');
        }
    };

    const handleSwapLanguages = () => {
        setSourceLanguage(targetLanguage);
        setTargetLanguage(sourceLanguage);
    };

    return (
        <TraducView
            documents={documents}
            rejectedDocuments={rejectedDocuments}
            sourceLanguage={sourceLanguage}
            targetLanguage={targetLanguage}
            compress={compress}
            activeSection={activeSection}
            storageError={storageError}
            chatMessages={chatMessages}
            chatLoading={chatLoading}
            chatError={chatError}
            plainText={plainText}
            translatedText={translatedText}
            textLoading={textLoading}
            textError={textError}
            onSourceLanguageChange={(language) => {
                setSourceLanguage(language);
                setTranslatedText(undefined);
                setTextError(undefined);
            }}
            onTargetLanguageChange={(language) => {
                setTargetLanguage(language);
                setTranslatedText(undefined);
                setTextError(undefined);
            }}
            onSwapLanguages={() => {
                handleSwapLanguages();
                setTranslatedText(undefined);
                setTextError(undefined);
            }}
            onCompressChange={setCompress}
            onFilesSelected={handleFilesSelected}
            onPlainTextChange={(text) => {
                setPlainText(text);
                setTranslatedText(undefined);
                setTextError(undefined);
            }}
            onTranslateText={handleTranslateText}
            onSendChat={onSendChat}
            onClearChat={onClearChat}
            onStartTranslation={handleStartTranslation}
            onDownload={handleDownload}
            onOpenDocument={(id) => void handleOpenDocument(id)}
            readerDocument={readerDocument}
            onCloseReader={handleCloseReader}
            onRemoveDocument={(id) => void handleRemoveDocument(id)}
            onSectionChange={setActiveSection}
            onDismissRejection={(index) => setRejectedDocuments((current) => current.filter((_, itemIndex) => itemIndex !== index))}
        />
    );
}

export default TraducController;
