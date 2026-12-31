export default function (pi) {
  pi.on("session_start", (_event, ctx) => {
    ctx.ui.setStatus("startup", "启动 😀\nFull startup detail");
    ctx.ui.setWidget("startup-widget", ["Widget headline", "Widget line 2"]);
  });
  pi.registerCommand("bridge-test-update", {
    description: "Local status observer compatibility test (no model)",
    handler: async (_args, ctx) => {
      ctx.ui.setStatus("startup", "Command detail");
      ctx.ui.setWidget("startup-widget", ["Updated widget"]);
    },
  });
  pi.registerCommand("bridge-test-clear", {
    description: "Local status removal compatibility test (no model)",
    handler: async (_args, ctx) => {
      ctx.ui.setStatus("startup", undefined);
      ctx.ui.setWidget("startup-widget", undefined);
    },
  });
}
