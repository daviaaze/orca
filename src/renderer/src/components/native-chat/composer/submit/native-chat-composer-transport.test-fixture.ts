import type { NativeChatStructuredComposerTransport } from './native-chat-structured-composer-transport'

export const composerTransport: NativeChatStructuredComposerTransport = {
  capturePresentation: () => () => true,
  send: () => true,
  dispatchCommand: async () => ({ handled: false, accepted: false, error: null }),
  optionsSurface: {
    getSnapshot: () => [],
    setOption: async () => ({ snapshot: [] }),
    invokeAction: async () => ({ snapshot: [] }),
    subscribe: () => () => {}
  },
  optionSnapshot: [],
  onError: () => {},
  runtime: 'local',
  sessionId: 'composer-perf',
  runtimeEnvironmentId: null
}
