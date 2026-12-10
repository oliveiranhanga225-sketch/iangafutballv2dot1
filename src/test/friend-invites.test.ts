import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { describe, expect, it, vi } from 'vitest';

const game = readFileSync('public/jogo.html', 'utf8');
const start = game.indexOf('async function friendCall(');
const end = game.indexOf('async function syncFriendInbox(', start);
const source = game.slice(start, end);

function delivery(rpc: ReturnType<typeof vi.fn>) {
  const context = {
    acct: { publicId: 'IF-SENDER' },
    friendRpc: rpc,
    setTimeout: (resolve: () => void) => resolve(),
  };
  runInNewContext(`${source};this.deliver=deliverFriendMessage;this.error=friendDeliveryError;`, context);
  return context as typeof context & {
    deliver: (friend: object, kind: string, payload: object) => Promise<unknown>;
    error: (error: unknown) => string;
  };
}

describe('Friend and room invitation delivery', () => {
  it('registers the sender before sending and normalizes the recipient ID', async () => {
    const rpc = vi.fn().mockResolvedValue('message-id');
    const api = delivery(rpc);
    await api.deliver({ id: ' if-recipient ', nick: ' Ana ' }, 'friend', {});
    expect(rpc.mock.calls.map(call => call[0])).toEqual(['if_register', 'if_send']);
    expect(rpc.mock.calls[1]?.[1]).toMatchObject({ _id: 'IF-RECIPIENT', _name: 'Ana', _kind: 'friend' });
  });

  it('retries a temporary server failure once', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('unavailable'), { status: 503 }))
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('message-id');
    const api = delivery(rpc);
    await expect(api.deliver({ id: 'IF-B', nick: 'Bia' }, 'room', { code: 'ABC123' })).resolves.toBe('message-id');
    expect(rpc).toHaveBeenCalledTimes(4);
  });

  it('does not retry a recipient that does not exist', async () => {
    const rpc = vi.fn()
      .mockResolvedValueOnce(undefined)
      .mockRejectedValueOnce(Object.assign(new Error('friend_not_found'), { status: 400 }));
    const api = delivery(rpc);
    await expect(api.deliver({ id: 'IF-MISSING', nick: 'Nobody' }, 'friend', {})).rejects.toThrow('friend_not_found');
    expect(rpc).toHaveBeenCalledTimes(2);
    expect(api.error(Object.assign(new Error('friend_not_found'), { status: 400 }))).toContain('Amigo não encontrado');
  });

  it('restores an account the server no longer recognizes and then sends', async () => {
    const forbidden = Object.assign(new Error('{"message":"forbidden"}'), { status: 400 });
    const rpc = vi.fn()
      .mockRejectedValueOnce(forbidden)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce(undefined)
      .mockResolvedValueOnce('message-id');
    const api = delivery(rpc);
    await expect(api.deliver({ id: 'IF-B', nick: 'Bia' }, 'friend', {})).resolves.toBe('message-id');
    expect(rpc.mock.calls.map(call => call[0])).toEqual(['if_register', 'ip_save', 'if_register', 'if_send']);
  });

  it('shows the server reason instead of blaming the internet when the server answers', () => {
    const api = delivery(vi.fn());
    const refused = Object.assign(new Error('{"message":"limit_reached"}'), { status: 400 });
    expect(api.error(refused)).toContain('limit_reached');
    expect(api.error(refused)).not.toContain('internet');
    expect(api.error(new TypeError('Failed to fetch'))).toContain('internet');
  });

  it('identifies a stale account session instead of blaming the internet connection', async () => {
    const forbidden = Object.assign(new Error('{"message":"forbidden"}'), { status: 400 });
    const rpc = vi.fn().mockRejectedValue(forbidden);
    const api = delivery(rpc);
    await expect(api.deliver({ id: 'IF-B', nick: 'Bia' }, 'friend', {})).rejects.toThrow('forbidden');
    expect(rpc.mock.calls.map(call => call[0])).toEqual(['if_register', 'ip_save']);
    expect(api.error(forbidden)).toBe('Sua sessão da conta não é mais válida. Entre novamente para enviar o pedido.');
  });
});
