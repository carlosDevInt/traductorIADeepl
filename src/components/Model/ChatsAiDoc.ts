import type { ChatMessage } from './TraducModel';

export type ChatAction = 'chat' | 'summary';

export async function requestChatAnswer(action: ChatAction, messages: ChatMessage[]): Promise<string> {
    const response = await fetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({
            action,
            messages: messages.slice(-24).map(({ role, content, attachments }) => ({
                role,
                content,
                ...(attachments ? { attachments } : {}),
            })),
        }),
    });

    if (!response.ok) {
        let errorMessage = `Error del servidor (${response.status}).`;
        try {
            const body = await response.json() as { error?: string };
            errorMessage = body.error ?? errorMessage;
        } catch {
            // Keep the HTTP status when the server response is not JSON.
        }
        throw new Error(errorMessage);
    }

    const result = await response.json() as { answer?: unknown };
    if (typeof result.answer !== 'string' || !result.answer.trim()) {
        throw new Error('Gemini devolvió una respuesta vacía.');
    }
    return result.answer;
}
