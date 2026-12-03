export interface TextArtifactAction {
  actionType: "artifact.create_text";
  payload: {
    name: string;
    content: string;
    artifactType: "text";
  };
}

export type TaskAction = TextArtifactAction;

export function validateTaskAction(input: unknown): TaskAction | null {
  if (!input || typeof input !== "object" || Array.isArray(input)) return null;
  const action = input as Record<string, unknown>;
  if (Object.keys(action).length !== 2 ||
      !Object.prototype.hasOwnProperty.call(action, "actionType") ||
      !Object.prototype.hasOwnProperty.call(action, "payload") ||
      action.actionType !== "artifact.create_text" ||
      !action.payload || typeof action.payload !== "object" || Array.isArray(action.payload)) {
    return null;
  }
  const payload = action.payload as Record<string, unknown>;
  if (Object.keys(payload).length !== 3 ||
      !Object.prototype.hasOwnProperty.call(payload, "name") ||
      !Object.prototype.hasOwnProperty.call(payload, "content") ||
      !Object.prototype.hasOwnProperty.call(payload, "artifactType") ||
      typeof payload.name !== "string" || !payload.name.trim() || payload.name.trim().length > 160 ||
      typeof payload.content !== "string" || !payload.content.trim() || payload.content.length > 8_000 ||
      payload.artifactType !== "text") {
    return null;
  }
  return {
    actionType: "artifact.create_text",
    payload: { name: payload.name.trim(), content: payload.content, artifactType: "text" },
  };
}
