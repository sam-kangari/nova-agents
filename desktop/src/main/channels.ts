// IPC channel names shared between the main process and the preload script.

export const CH = {
  // Actions
  actionAdd: "nova:actions:add",
  actionEdit: "nova:actions:edit",
  actionApprove: "nova:actions:approve",
  actionSendBack: "nova:actions:sendBack",
  actionRequeue: "nova:actions:requeue",
  actionContinue: "nova:actions:continue",
  actionCancel: "nova:actions:cancel",
  actionRemove: "nova:actions:remove",
  actionRestore: "nova:actions:restore",
  actionSetModel: "nova:actions:setModel",
  actionSetAgentEnabled: "nova:actions:setAgentEnabled",
  actionSetConfig: "nova:actions:setConfig",
  actionSetArchitect: "nova:actions:setArchitect",
  actionMove: "nova:actions:move",
  actionAddAgent: "nova:actions:addAgent",
  actionRemoveAgent: "nova:actions:removeAgent",

  // Board
  boardCurrent: "nova:board:current",
  boardChange: "nova:board:change",

  // Team
  teamStart: "nova:team:start",
  teamStop: "nova:team:stop",
  teamState: "nova:team:state",
  teamOutput: "nova:team:output",
  teamOnState: "nova:team:onState",
  teamOnEvent: "nova:team:onEvent",

  // Architect
  architectState: "nova:architect:state",
  architectStart: "nova:architect:start",
  architectStop: "nova:architect:stop",
  architectForgetChat: "nova:architect:forgetChat",
  architectSendGoal: "nova:architect:sendGoal",
  architectOpenPhone: "nova:architect:openPhone",
  architectHistory: "nova:architect:history",
  architectWrite: "nova:architect:write",
  architectResize: "nova:architect:resize",
  architectDrawn: "nova:architect:drawn",
  architectOnData: "nova:architect:onData",
  architectOnState: "nova:architect:onState",
  architectNudges: "nova:architect:nudges",
  architectOnNudges: "nova:architect:onNudges",
  architectAnswerNudge: "nova:architect:answerNudge",

  // Task inspection
  taskLog: "nova:task:log",
  taskChanges: "nova:task:changes",

  // Projects
  projectsList: "nova:projects:list",
  projectsCurrent: "nova:projects:current",
  projectsChoose: "nova:projects:choose",
  projectsInspect: "nova:projects:inspect",
  projectsOpen: "nova:projects:open",
  projectsClose: "nova:projects:close",
  projectsRemove: "nova:projects:remove",
  projectsOnOpen: "nova:projects:onOpen",

  // Tools
  toolsDiscover: "nova:tools:discover",
  toolsLocalModels: "nova:tools:localModels",
  toolsMatchLocal: "nova:tools:matchLocal",

  // App
  appCopy: "nova:app:copy",
  appQuitRequest: "nova:app:quitRequest",
  appQuitShown: "app:quit-shown",
  appAnswerQuit: "nova:app:answerQuit",
} as const;
