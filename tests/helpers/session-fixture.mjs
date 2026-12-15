import {ArraySessionData} from '@deepseek-ai/dsh-session-data';
import {Session} from '@deepseek-ai/dsh-session-store';
import {buildSessionHeader} from '@deepseek-ai/dsh-session';

// Session fixtures exercise the real DSH 0.3 Session and surface implementation.
// The host state registry is unrelated to message/surface semantics here.
const stateService = {
  getState: () => undefined,
  getStates: () => ({asOfSeq: -1, states: {}, meta: {}}),
  register: () => () => Promise.resolve(),
};

function dataFor(id, events, header, inheritedEventCount) {
  const actualHeader = header ?? buildSessionHeader(id);
  return new ArraySessionData({
    header: actualHeader,
    inheritedEventCount,
    events: [...events],
  }, stateService);
}

export function createSession(id, events = [], header, inheritedEventCount = 0) {
  return Session.fromData(dataFor(id, events, header, inheritedEventCount), {mode: 'create'});
}

export function restoreSession(id, events, header, inheritedEventCount) {
  return Session.fromData(dataFor(id, events, header, inheritedEventCount), {mode: 'restore'});
}
