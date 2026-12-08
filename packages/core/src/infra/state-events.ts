import EventEmitter from "node:events";

/** 全局轻量状态变迁事件总线，供内核与基础设施共享。 */
class StateEventBus extends EventEmitter {}
export const stateEventBus = new StateEventBus();
stateEventBus.setMaxListeners(200);
