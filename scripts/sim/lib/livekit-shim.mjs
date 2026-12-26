// Stand-in for livekit-server-sdk inside Edge Functions under test.
// Room passes (AccessToken) and webhook signature checks are the REAL library.
// Room commands are answered by sim.rooms, unless sim.realRooms is true (then
// they go to a real LiveKit server).
import * as real from 'livekit-server-sdk';

export const AccessToken = real.AccessToken;
export const WebhookReceiver = real.WebhookReceiver;

export class RoomServiceClient {
  constructor(host, key, secret) {
    if (globalThis.__sim.realRooms) return new real.RoomServiceClient(host, key, secret);
  }
  async #run(name, args) {
    const sim = globalThis.__sim;
    sim.log.push({ kind: 'room', name, args });
    const handler = sim.rooms?.[name];
    if (!handler) throw new Error(`sim: nothing scripted for room ${name}`);
    return handler(...args);
  }
  listParticipants(room) {
    return this.#run('listParticipants', [room]);
  }
  removeParticipant(room, identity) {
    return this.#run('removeParticipant', [room, identity]);
  }
  deleteRoom(room) {
    return this.#run('deleteRoom', [room]);
  }
}
