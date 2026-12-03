import type { ClientConnectionRpc } from '@deepseek-ai/dsh-client-connection/client';
import type { RequestData } from '../contracts.ts';
export type ClientApi = <T>(method: string, data?: RequestData, signal?: AbortSignal) => Promise<T>;
export function createApi(connection: ClientConnectionRpc): ClientApi {
    return async function request<T>(method: string, data: RequestData = {}, signal?: AbortSignal): Promise<T> {
        const result = await connection.call('/api', 'joyhouse-creator/call', { method, params: data }, signal);
        if (!result.ok)
            throw new Error(result.error.message);
        return result.value as T;
    };
}
