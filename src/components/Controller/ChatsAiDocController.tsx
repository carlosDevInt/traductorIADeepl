import { useCallback, useEffect, useRef, useState } from 'react';
import { extractDocumentText } from '../Model/DocumentText';
import { requestChatAnswer, type ChatAction } from '../Model/ChatsAiDoc';
import {
    loadChatMessages,
    saveChatMessages,
    type ChatMessage,
} from '../Model/TraducModel';

const MAX_FILE_SIZE = 20 * 1024 * 1024;
const MAX_ATTACHMENT_TEXT_LENGTH = 30_000;
const MAX_TOTAL_ATTACHMENT_TEXT_LENGTH = 60_000;
const SUPPORTED_EXTENSIONS = new Set(['.pdf', '.docx', '.xlsx']);

export function useChatsAiDocController() {
    const [chatMessages, setChatMessages] = useState<ChatMessage[]>([]);
    const [chatLoading, setChatLoading] = useState(false);
    const [chatError, setChatError] = useState<string>();
    const chatMessagesRef = useRef<ChatMessage[]>([]);

    const commitChatMessages = useCallback((messages: ChatMessage[]) => {
        chatMessagesRef.current = messages;
        setChatMessages(messages);
        try {
            saveChatMessages(messages);
            setChatError(undefined);
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'No se pudo guardar la conversación.');
        }
    }, []);

    useEffect(() => {
        try {
            const savedMessages = loadChatMessages();
            chatMessagesRef.current = savedMessages;
            setChatMessages(savedMessages);
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'No se pudo recuperar el chat local.');
        }
    }, []);

    const onSendChat = useCallback(async (
        message: string,
        action: ChatAction = 'chat',
        files: File[] = [],
    ): Promise<boolean> => {
        if (chatLoading) return false;
        const trimmed = message.trim();
        if (action === 'chat' && !trimmed && files.length === 0) return false;
        if (action === 'summary' && chatMessagesRef.current.length === 0) return false;

        setChatLoading(true);
        setChatError(undefined);
        try {
            const attachments: NonNullable<ChatMessage['attachments']> = [];
            let totalAttachmentTextLength = 0;
            for (const file of files) {
                const extension = file.name.slice(file.name.lastIndexOf('.')).toLowerCase();
                if (!SUPPORTED_EXTENSIONS.has(extension)) throw new Error(`${file.name}: usa PDF, DOCX o XLSX.`);
                if (file.size === 0) throw new Error(`${file.name}: el archivo está vacío.`);
                if (file.size > MAX_FILE_SIZE) throw new Error(`${file.name}: el máximo para el chat es 20 MB.`);

                const content = await extractDocumentText(file, file.name);
                if (!content.trim()) {
                    throw new Error(`${file.name}: no se encontró texto legible. Los PDF escaneados requieren OCR.`);
                }
                if (content.length > MAX_ATTACHMENT_TEXT_LENGTH) {
                    throw new Error(`${file.name}: su texto supera el máximo de 30.000 caracteres.`);
                }
                totalAttachmentTextLength += content.length;
                if (totalAttachmentTextLength > MAX_TOTAL_ATTACHMENT_TEXT_LENGTH) {
                    throw new Error('El texto total adjunto supera el máximo de 60.000 caracteres por mensaje.');
                }
                attachments.push({ name: file.name, content });
            }

            const userMessage: ChatMessage | undefined = action === 'chat'
                ? {
                    id: crypto.randomUUID(),
                    role: 'user',
                    content: trimmed || 'Revisa los documentos adjuntos y ayúdame con su contenido.',
                    createdAt: Date.now(),
                    attachments: attachments.length > 0 ? attachments : undefined,
                }
                : undefined;
            const conversation = userMessage
                ? [...chatMessagesRef.current, userMessage]
                : chatMessagesRef.current;
            if (conversation.length === 0) return false;

            if (userMessage) commitChatMessages(conversation);
            const answer = await requestChatAnswer(action, conversation);
            commitChatMessages([
                ...chatMessagesRef.current,
                { id: crypto.randomUUID(), role: 'assistant', content: answer, createdAt: Date.now() },
            ]);
            return true;
        } catch (error) {
            setChatError(error instanceof Error ? error.message : 'No se pudo obtener una respuesta de Gemini.');
            return false;
        } finally {
            setChatLoading(false);
        }
    }, [chatLoading, commitChatMessages]);

    const onClearChat = useCallback(() => commitChatMessages([]), [commitChatMessages]);

    return { chatMessages, chatLoading, chatError, onSendChat, onClearChat };
}
