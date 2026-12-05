const sectionConfig = {
  overview: { title: "Overview", subtitle: "One coordinated office for people, agents, knowledge, and work." },
  workforce: { title: "AI Workforce", subtitle: "Specialized agents, responsibilities, and operating status.", endpoint: "/api/agents", label: "Agents" },
  "central-agent": { title: "Central Agent", subtitle: "Prepare, validate, and submit coordinated work plans for owner approval." },
  offices: { title: "AI Offices", subtitle: "Departments, office rooms, and assigned agents.", endpoint: "/api/offices", label: "Departments and rooms" },
  projects: { title: "Projects", subtitle: "Organization projects and their current status.", endpoint: "/api/projects", label: "Projects" },
  tasks: { title: "Task Engine", subtitle: "Work intake, delegation, execution, and recovery.", endpoint: "/api/tasks", label: "Tasks" },
  knowledge: { title: "Shared Brain", subtitle: "Organizational knowledge, decisions, and lessons.", endpoint: "/api/knowledge", label: "Knowledge records" },
  messenger: { title: "Messenger", subtitle: "Conversations and coordination across the office.", endpoint: "/api/conversations", label: "Conversations" },
  notifications: { title: "Notifications", subtitle: "Member-specific updates and unread state.", endpoint: "/api/notifications", label: "Notifications" },
  approvals: { title: "Approvals", subtitle: "Owner-controlled decisions for sensitive operations.", endpoint: "/api/approvals", label: "Approval requests" },
  automation: { title: "Automation", subtitle: "Controlled schedules and repeatable workflows.", endpoint: "/api/automations", label: "Automations" },
  analytics: { title: "Analytics", subtitle: "Operational performance, usage, and reliability.", endpoint: "/api/analytics/overview", label: "Metrics" },
  monitoring: { title: "Monitoring", subtitle: "Database reachability, failed tasks, expired leases, and incidents.", endpoint: "/api/monitoring", label: "Health checks" },
  security: { title: "Security & Audit", subtitle: "Organization-scoped audit events and security evidence.", endpoint: "/api/audit", label: "Audit events" },
  incidents: { title: "Incidents", subtitle: "Track, acknowledge, and resolve workspace incidents.", endpoint: "/api/incidents", label: "Incidents" },
  providers: { title: "AI Providers", subtitle: "Registered provider/model eligibility and quota usage. Execution remains disabled.", endpoint: "/api/providers", label: "Providers" },
  mcp: { title: "MCP Registry", subtitle: "Registered MCP servers and tools. External execution remains disabled.", endpoint: "/api/mcp", label: "MCP servers" },
  administration: { title: "Administration", subtitle: "Organization access and member invitations.", endpoint: "/api/invitations", label: "Invitations" }
};

const $ = (id) => document.getElementById(id);
let currentMember = null;
let activeView = "overview";
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({
  "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;"
}[char]));

function setNotice(title, detail, kind = "") {
  const notice = $("notice");
  notice.className = `notice ${kind}`.trim();
  notice.replaceChildren();
  const strong = document.createElement("strong");
  const span = document.createElement("span");
  strong.textContent = title;
  span.textContent = detail;
  notice.append(strong, span);
}

async function api(path) {
  const response = await fetch(path, {
    method: "GET",
    headers: { "accept": "application/json" },
    credentials: "same-origin",
    cache: "no-store"
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(body?.error?.message || `Request failed (${response.status})`);
    failure.code = body?.error?.code || "REQUEST_FAILED";
    throw failure;
  }
  return body;
}

async function apiRequest(path, method, payload) {
  const response = await fetch(path, {
    method,
    headers: {
      "accept": "application/json",
      ...(payload === undefined ? {} : { "content-type": "application/json" })
    },
    credentials: "same-origin",
    cache: "no-store",
    ...(payload === undefined ? {} : { body: JSON.stringify(payload) })
  });
  const body = await response.json().catch(() => ({}));
  if (!response.ok) {
    const failure = new Error(body?.error?.message || `Request failed (${response.status})`);
    failure.code = body?.error?.code || "REQUEST_FAILED";
    throw failure;
  }
  return body;
}

let centralPlanTasks = [];
let centralActiveAgents = [];
let editingCentralPlan = null;

function renderCentralPlanTasks() {
  const list = $("central-plan-task-list");
  list.replaceChildren();
  if (!centralPlanTasks.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const strong = document.createElement("strong");
    strong.textContent = "No tasks added yet";
    const p = document.createElement("p");
    p.textContent = "Add one or more tasks to build a draft plan.";
    empty.append(strong, p);
    list.append(empty);
    return;
  }
  for (const task of centralPlanTasks) {
    const row = document.createElement("article");
    row.className = "record-row";
    const detail = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = task.title;
    const meta = document.createElement("small");
    meta.textContent = `${task.id} · Priority ${task.priority}${task.assignedAgentId ? " · Assigned" : " · Unassigned"} · ${task.action?.actionType === "artifact.create_text" ? "Typed action: create text artifact" : "Manual task"}`;
    const description = document.createElement("p");
    description.textContent = task.description || "No additional description.";
    const remove = document.createElement("button");
    remove.type = "button";
    remove.className = "button button-quiet";
    remove.textContent = "Remove";
    remove.addEventListener("click", () => {
      centralPlanTasks = centralPlanTasks.filter(item => item.id !== task.id);
      centralPlanTasks.forEach(item => {
        item.dependsOn = item.dependsOn.filter(id => id !== task.id);
      });
      renderCentralPlanTasks();
    });
    detail.append(title, meta, description);
    row.append(detail, remove);
    list.append(row);
  }
}

async function loadCentralAgent() {
  const [agents, plans] = await Promise.all([api("/api/agents"), api("/api/central-agent/plans")]);
  centralActiveAgents = (agents.items || []).filter(agent => agent.status === "active");
  const select = $("central-task-agent");
  const selected = select.value;
  select.replaceChildren();
  const unassigned = document.createElement("option");
  unassigned.value = "";
  unassigned.textContent = "Unassigned";
  select.append(unassigned);
  for (const agent of centralActiveAgents) {
    const option = document.createElement("option");
    option.value = agent.id;
    option.textContent = agent.name;
    select.append(option);
  }
  if (centralActiveAgents.some(agent => agent.id === selected)) select.value = selected;
  renderCentralPlans(plans.items || []);
}

function renderCentralPlans(plans) {
  const list = $("central-plan-records");
  list.replaceChildren();
  if (!plans.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const strong = document.createElement("strong");
    strong.textContent = "No saved plans";
    const p = document.createElement("p");
    p.textContent = "Validated plans will appear here as drafts. Nothing runs automatically.";
    empty.append(strong, p);
    list.append(empty);
    return;
  }
  for (const plan of plans) {
    const row = document.createElement("article");
    row.className = "record-row";
    const detail = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = plan.goal;
    const meta = document.createElement("small");
    meta.textContent = `${plan.status.replaceAll("_", " ")} · Revision ${plan.revision} · ${plan.createdAt || ""}`;
    detail.append(title, meta);
    const actions = document.createElement("div");
    actions.className = "record-actions";
    const view = document.createElement("button");
    view.type = "button";
    view.className = "button button-quiet";
    view.textContent = "Details";
    view.addEventListener("click", async () => {
      try {
        const result = await api(`/api/central-agent/plans/${encodeURIComponent(plan.id)}`);
        const detailText = (result.plan.tasks || []).map(task => `${task.title} [${task.id}]`).join(" · ");
        setNotice("Plan details", detailText || "No tasks in this plan.", "success");
      } catch (error) { setNotice("Could not load plan", error.message, "error"); }
    });
    actions.append(view);
    if (plan.status === "draft") {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "button button-quiet";
      edit.textContent = "Edit draft";
      edit.addEventListener("click", async () => {
        edit.disabled = true;
        try {
          const result = await api(`/api/central-agent/plans/${encodeURIComponent(plan.id)}`);
          editingCentralPlan = { id: plan.id, revision: result.plan.revision };
          $("central-plan-goal").value = result.plan.goal;
          centralPlanTasks = (result.plan.tasks || []).map(task => ({
            id: task.id,
            title: task.title,
            description: task.description || "",
            dependsOn: Array.isArray(task.dependsOn) ? task.dependsOn : [],
            priority: task.priority,
            assignedAgentId: task.assignedAgentId || null
          }));
          $("central-save-plan").textContent = "Save draft changes";
          $("central-cancel-edit").hidden = false;
          $("central-plan-error").textContent = "";
          renderCentralPlanTasks();
          $("central-plan-goal").focus();
        } catch (error) { setNotice("Could not open draft", error.message, "error"); }
        finally { edit.disabled = false; }
      });
      const approve = document.createElement("button");
      approve.type = "button";
      approve.className = "button button-quiet";
      approve.textContent = "Request owner approval";
      approve.addEventListener("click", async () => {
        approve.disabled = true;
        try {
          await apiRequest("/api/approvals", "POST", {
            actionType: "central_agent.plan.execute",
            targetType: "central_agent_plan",
            targetId: plan.id,
            summary: `Review Central Agent plan: ${plan.goal.slice(0, 360)}`
          });
          setNotice("Approval requested", "The plan is pending an owner decision. It has not been executed.", "success");
          await loadCentralAgent();
        } catch (error) { setNotice("Approval request failed", error.message, "error"); approve.disabled = false; }
      });
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "button button-quiet";
      cancel.textContent = "Cancel draft";
      cancel.addEventListener("click", async () => {
        cancel.disabled = true;
        try {
          await apiRequest(`/api/central-agent/plans/${encodeURIComponent(plan.id)}`, "DELETE");
          setNotice("Draft cancelled", "The plan was cancelled and retained in the audit history.", "success");
          await loadCentralAgent();
        } catch (error) { setNotice("Cancellation failed", error.message, "error"); cancel.disabled = false; }
      });
      actions.append(edit, approve, cancel);
    }
    row.append(detail, actions);
    list.append(row);
  }
}

function renderRecords(items, label) {
  $("record-count").textContent = `${items.length} ${label.toLowerCase()}`;
  const list = $("data-list");
  list.replaceChildren();
  if (!items.length) {
    const empty = document.createElement("div");
    empty.className = "empty-state";
    const strong = document.createElement("strong");
    strong.textContent = `No ${label.toLowerCase()} yet`;
    const p = document.createElement("p");
    p.textContent = "No records are available yet. Use the available create action to add the first item.";
    empty.append(strong, p);
    list.append(empty);
    return;
  }
  for (const item of items) {
    const row = document.createElement("div");
    row.className = "record-row";
    const main = document.createElement("div");
    const title = document.createElement("strong");
    title.textContent = item.summary || item.name || item.title || item.email || item.metric || item.action || item.displayName || item.display_name || item.serverName || item.providerKey || "Untitled record";
    const meta = document.createElement("small");
    meta.textContent = item.action_type
      ? `${item.action_type} · ${item.risk_level || "risk pending"}`
      : item.decision || item.lesson || item.description || item.purpose || item.category || item.createdAt || item.created_at || "";
    if (item.rationale) meta.textContent += ` · Rationale: ${item.rationale}`;
    if (activeView === "security") meta.textContent = [item.outcome, item.actorType, item.actorId, item.createdAt].filter(Boolean).join(" · ");
    if (activeView === "providers") meta.textContent = item.recordType === "model" ? [`Model: ${item.modelKey}`, item.freeEligible ? "Free eligibility marked" : "Free eligibility unverified", `Max output: ${item.maxOutputTokens}`].join(" · ") : [item.providerKey, item.freeEligible ? "Free eligibility marked" : "Free eligibility unverified", ...(item.credentialStatuses || []).map((credential) => `${credential.credentialKind}: ${credential.status}`)].filter(Boolean).join(" · ");
    if (activeView === "mcp") meta.textContent = item.recordType === "tool" ? [`Tool: ${item.toolKey}`, item.serverName, item.requiresApproval ? "Approval required" : "Approval not marked"].filter(Boolean).join(" · ") : item.endpoint || "";
    if (activeView === "offices") meta.textContent = item.recordType === "room" ? `Room · ${item.roomType} · ${item.departmentName || "No department"} · ${item.agentName || "No agent assigned"}` : `Department · ${item.description || ""} · Lead: ${item.leadAgentName || "Unassigned"}`;
    if (activeView === "incidents") meta.textContent = [item.severity, item.source, item.createdAt].filter(Boolean).join(" · ");
    if (activeView === "notifications") meta.textContent = [item.category, item.body, item.createdAt, item.readAt ? "Read" : "Unread"].filter(Boolean).join(" · ");
    if (item.metric) meta.textContent = [item.status ? `Status: ${item.status}` : "", item.total !== undefined ? `Total: ${item.total}` : "", item.active !== undefined ? `Active: ${item.active}` : "", item.open !== undefined ? `Open: ${item.open}` : "", item.failed !== undefined ? `Failed: ${item.failed}` : "", item.pending !== undefined ? `Pending: ${item.pending}` : "", item.count !== null && item.count !== undefined ? `Count: ${item.count}` : ""].filter(Boolean).join(" · ");
    if (activeView === "administration" && item.recordType === "invitation") meta.textContent = `Invitation · Role: ${item.role} · Expires: ${item.expiresAt || "—"}`;
    if (activeView === "administration" && item.recordType === "member") meta.textContent = `Member · Role: ${item.role} · Joined: ${item.joinedAt || "—"}`;
    main.append(title, meta);
    const status = document.createElement("span");
    status.className = "record-status";
    status.textContent = item.status || (item.enabled === 1 ? "Enabled" : item.enabled === 0 ? "Disabled" : "Registered");
    row.append(main, status);
    if (activeView === "incidents" && item.id && item.status !== "resolved" && ["owner", "admin"].includes(currentMember?.role)) {
      const actions = document.createElement("div");
      actions.className = "record-actions";
      for (const status of ["acknowledged", "resolved"]) {
        const action = document.createElement("button");
        action.type = "button";
        action.className = `record-action ${status === "resolved" ? "approve" : ""}`;
        action.dataset.incidentStatus = status;
        action.dataset.incidentId = item.id;
        action.textContent = status === "acknowledged" ? "Acknowledge" : "Resolve";
        actions.append(action);
      }
      row.append(actions);
    }
    if (activeView === "administration" && item.recordType === "member" && item.role !== "owner" && currentMember?.role === "owner") {
      const roleSelect = document.createElement("select");
      roleSelect.className = "member-role-select";
      roleSelect.setAttribute("aria-label", `Role for ${item.email}`);
      for (const role of ["admin", "manager", "member", "viewer"]) {
        const option = document.createElement("option");
        option.value = role; option.textContent = role; option.selected = role === item.role;
        roleSelect.append(option);
      }
      roleSelect.dataset.memberRole = item.id;
      row.append(roleSelect);
    }
    if (activeView === "administration" && item.recordType === "member" && item.role !== "owner" && ["owner", "admin"].includes(currentMember?.role)) {
      const action = document.createElement("button");
      action.type = "button";
      action.className = `record-action ${item.status === "active" ? "reject" : "approve"}`;
      action.dataset.memberStatus = item.status === "active" ? "suspended" : "active";
      action.dataset.memberId = item.id;
      action.textContent = item.status === "active" ? "Suspend" : "Reactivate";
      row.append(action);
    }
    if (activeView === "administration" && item.recordType === "invitation" && item.id && item.status === "pending" && ["owner", "admin"].includes(currentMember?.role)) {
      const revoke = document.createElement("button");
      revoke.type = "button";
      revoke.className = "record-action reject";
      revoke.dataset.invitationRevoke = item.id;
      revoke.textContent = "Revoke";
      row.append(revoke);
    }
    if (activeView === "providers" && item.recordType !== "model" && item.id && currentMember?.role === "owner") {
      const configureCredential = document.createElement("button");
      configureCredential.type = "button";
      configureCredential.className = "record-action";
      configureCredential.dataset.providerCredential = item.id;
      configureCredential.textContent = "Configure credential";
      row.append(configureCredential);
      for (const credential of item.credentialStatuses || []) {
        if (credential.status !== "configured") continue;
        const revokeCredential = document.createElement("button");
        revokeCredential.type = "button";
        revokeCredential.className = "record-action reject";
        revokeCredential.dataset.providerCredentialRevoke = item.id;
        revokeCredential.dataset.credentialKind = credential.credentialKind;
        revokeCredential.textContent = `Revoke ${credential.credentialKind}`;
        row.append(revokeCredential);
      }
      const addModel = document.createElement("button");
      addModel.type = "button";
      addModel.className = "record-action";
      addModel.dataset.providerModels = item.id;
      addModel.textContent = "Add model";
      row.append(addModel);
    }
    if (activeView === "mcp" && item.recordType !== "tool" && item.id && currentMember?.role === "owner") {
      const addTool = document.createElement("button");
      addTool.type = "button";
      addTool.className = "record-action";
      addTool.dataset.mcpTools = item.id;
      addTool.textContent = "Add tool";
      row.append(addTool);
    }
    if (activeView === "workforce" && item.id && ["owner", "admin"].includes(currentMember?.role)) {
      const capabilities = document.createElement("button");
      capabilities.type = "button"; capabilities.className = "record-action";
      capabilities.dataset.agentCapabilities = item.id; capabilities.textContent = "Capabilities"; row.append(capabilities);
    }

    if (activeView === "workforce" && item.id && ["owner", "admin"].includes(currentMember?.role)) {
      const instructions = document.createElement("button");
      instructions.type = "button";
      instructions.className = "record-action";
      instructions.dataset.agentInstructions = item.id;
      instructions.textContent = "Instructions";
      row.append(instructions);
    }
    if (activeView === "notifications" && item.id && !item.readAt) {
      const read = document.createElement("button");
      read.type = "button";
      read.className = "record-action";
      read.dataset.notificationRead = item.id;
      read.textContent = "Mark read";
      row.append(read);
    }
    if (activeView === "automation" && item.id) {
      const history = document.createElement("button");
      history.type = "button";
      history.className = "record-action";
      history.dataset.automationRuns = item.id;
      history.textContent = "Run history";
      row.append(history);
    }
    if (activeView === "messenger" && item.id) {
      const open = document.createElement("button");
      open.type = "button";
      open.className = "record-action";
      open.dataset.conversationOpen = item.id;
      open.dataset.conversationTitle = item.title || "Conversation";
      open.textContent = "Open";
      row.append(open);
    }
    if (activeView === "projects" && item.id) {
      const milestones = document.createElement("button");
      milestones.type = "button";
      milestones.className = "record-action";
      milestones.dataset.projectMilestones = item.id;
      milestones.textContent = "Milestones";
      row.append(milestones);
    }
    if (activeView === "projects" && item.id && ["owner", "admin", "manager"].includes(currentMember?.role)) {
      const edit = document.createElement("button");
      edit.type = "button";
      edit.className = "record-action";
      edit.dataset.projectEdit = item.id;
      edit.dataset.projectRevision = String(item.revision || 1);
      edit.dataset.projectName = item.name || "";
      edit.dataset.projectDescription = item.description || "";
      edit.dataset.projectStatus = item.status || "planning";
      edit.textContent = "Edit";
      row.append(edit);
    }
    if (activeView === "tasks" && item.id) {
      const detail = document.createElement("button");
      detail.type = "button";
      detail.className = "record-action";
      detail.dataset.taskDetail = item.id;
      detail.dataset.taskAssignedAgent = item.assigned_agent_id || "";
      detail.textContent = "Details";
      row.append(detail);
    }
    if (activeView === "tasks" && item.id &&
        !["succeeded", "failed", "cancelled", "expired"].includes(item.status) &&
        (["owner", "admin", "manager"].includes(currentMember?.role) || item.created_by === currentMember?.id)) {
      const cancel = document.createElement("button");
      cancel.type = "button";
      cancel.className = "record-action reject";
      cancel.dataset.taskCancel = item.id;
      cancel.textContent = "Cancel task";
      row.append(cancel);
    }
    if (activeView === "approvals" && currentMember?.role === "owner" && item.status === "pending") {
      const actions = document.createElement("div");
      actions.className = "record-actions";
      for (const decision of ["approved", "rejected"]) {
        const button = document.createElement("button");
        button.type = "button";
        button.className = `record-action ${decision === "approved" ? "approve" : "reject"}`;
        button.dataset.approvalAction = decision;
        button.dataset.approvalId = item.id;
        button.textContent = decision === "approved" ? "Review / approve" : "Reject";
        actions.append(button);
      }
      row.append(actions);
    }
    list.append(row);
  }
}

async function refreshUnreadNotificationCount() {
  const badge = $("unread-notification-count");
  if (!badge || !currentMember) return;
  try {
    const data = await api("/api/notifications");
    const count = Math.max(0, Number(data.unreadCount) || 0);
    badge.textContent = count > 99 ? "99+" : String(count);
    badge.hidden = count === 0;
    badge.setAttribute("aria-label", count === 1 ? "1 unread notification" : String(count) + " unread notifications");
  } catch {
    badge.hidden = true;
  }
}
async function loadOverview() {
  const [agents, projects, tasks, approvals] = await Promise.all([
    api("/api/agents"), api("/api/projects"), api("/api/tasks"), api("/api/approvals")
  ]);
  $("metric-agents").textContent = agents.items.length;
  $("metric-projects").textContent = projects.items.filter((x) => x.status === "active").length;
  $("metric-tasks").textContent = tasks.items.filter((x) => !["succeeded", "failed", "cancelled", "expired"].includes(x.status)).length;
  $("metric-approvals").textContent = approvals.items.filter((x) => x.status === "pending").length;
}

async function openView(viewName) {
  activeView = viewName;
  const config = sectionConfig[viewName] || sectionConfig.overview;
  const authErrorMessages = {
  invalid_callback: "GitHub returned an incomplete sign-in response. Start a fresh sign-in.",
  invalid_state: "The sign-in request expired or could not be validated. Start a fresh sign-in.",
  token_exchange_failed: "GitHub could not complete the authorization code exchange. Wait briefly, then try once.",
  github_api_unavailable: "GitHub could not verify the account right now. Check GitHub status and retry later.",
  verified_email_required: "Your GitHub account needs a verified primary email address.",
  owner_access_required: "This GitHub account is not currently an organization owner.",
  access_denied: "This account is not authorized for this workspace.",
  sign_in_failed: "Sign-in could not be completed. The failure was recorded for diagnosis."
};
const authError = new URLSearchParams(location.search).get("auth_error");
if (authError && authErrorMessages[authError]) {
  history.replaceState(null, "", location.pathname + location.hash);
}
$("sign-in-button").addEventListener("click", () => {
  const button = $("sign-in-button");
  button.setAttribute("aria-disabled", "true");
  button.textContent = "Connecting to GitHub…";
  button.style.pointerEvents = "none";
});

document.querySelectorAll(".nav-item").forEach((button) => {
    button.classList.toggle("active", button.dataset.view === viewName);
  });
  document.querySelectorAll(".view").forEach((view) => view.classList.remove("active"));
  $("current-section").textContent = config.title;
  $("page-title").textContent = config.title;
  $("page-subtitle").textContent = config.subtitle;
  $("organization-settings-button").hidden = viewName !== "administration" || currentMember?.role !== "owner";
  $("new-automation-button").hidden = viewName !== "automation" || !["owner", "admin"].includes(currentMember?.role);
  $("new-conversation-button").hidden = viewName !== "messenger";
  $("new-project-button").hidden = viewName !== "projects";
  $("new-invitation-button").hidden = viewName !== "administration" || !["owner", "admin"].includes(currentMember?.role);
  $("new-incident-button").hidden = viewName !== "incidents" || !["owner", "admin"].includes(currentMember?.role);
  $("new-provider-button").hidden = viewName !== "providers" || currentMember?.role !== "owner";
  $("new-mcp-server-button").hidden = viewName !== "mcp" || currentMember?.role !== "owner";
  $("new-knowledge-button").hidden = viewName !== "knowledge";
  $("new-research-button").hidden = viewName !== "knowledge" || !["owner", "admin", "manager", "member"].includes(currentMember?.role);
  const canCreateKnowledge = ["owner", "admin", "manager", "member", "agent"].includes(currentMember?.role);
  $("new-decision-button").hidden = viewName !== "knowledge" || !canCreateKnowledge;
  $("new-lesson-button").hidden = viewName !== "knowledge" || !canCreateKnowledge;
  $("knowledge-search-form").hidden = viewName !== "knowledge";
  $("new-task-button").hidden = viewName !== "tasks";
  const centralNav = document.querySelector('.nav-item[data-view="central-agent"]');
  if (centralNav) centralNav.hidden = !["owner", "admin", "manager", "member"].includes(currentMember?.role);
  for (const restrictedView of ["security", "providers", "mcp", "incidents"]) {
    const nav = document.querySelector(`.nav-item[data-view="${restrictedView}"]`);
    if (nav) nav.hidden = !["owner", "admin"].includes(currentMember?.role);
  }

  if (viewName === "central-agent") {
    $("central-agent-view").classList.add("active");
    try { await loadCentralAgent(); }
    catch (error) { setNotice("Central Agent unavailable", error.message, "error"); }
    return;
  }

  if (viewName === "overview") {
    $("overview-view").classList.add("active");
    try { await loadOverview(); }
    catch (error) { setNotice("Sign-in or workspace setup required", error.message, "error"); }
    return;
  }

  $("data-view").classList.add("active");
  $("data-eyebrow").textContent = "OFFICE DIRECTORY";
  $("data-title").textContent = config.title;
  $("record-count").textContent = "Loading";
  $("data-list").textContent = "Loading records…";

  if (!config.endpoint) {
    $("record-count").textContent = "Not connected";
    $("data-list").textContent = "This module is planned; its backend workflow has not been implemented yet.";
    return;
  }
  try {
    if (viewName === "providers") {
      const data = await api("/api/providers");
      renderRecords([
        ...(data.items || []).map((item) => ({ ...item, recordType: "provider", credentialStatuses: (data.credentials || []).filter((credential) => credential.providerId === item.id) })),
        ...(data.models || []).map((item) => ({ ...item, recordType: "model" }))
      ], "Providers and models");
    } else if (viewName === "mcp") {
      const data = await api("/api/mcp");
      renderRecords([
        ...(data.items || []).map((item) => ({ ...item, recordType: "server" })),
        ...(data.tools || []).map((item) => ({ ...item, recordType: "tool" }))
      ], "MCP servers and tools");
    } else if (viewName === "administration") {
      const [members, invitations] = await Promise.all([api("/api/members"), api("/api/invitations")]);
      const records = [
        ...(members.items || []).map((item) => ({ ...item, recordType: "member" })),
        ...(invitations.items || []).map((item) => ({ ...item, recordType: "invitation" }))
      ];
      renderRecords(records, "Members and invitations");
    } else if (viewName === "knowledge") {
      const [documents, decisions, lessons, research] = await Promise.all([
        api("/api/knowledge"), api("/api/decisions"), api("/api/lessons"), api("/api/research")
      ]);
      const records = [
        ...(documents.items || []),
        ...(decisions.items || []).map((item) => ({ ...item, category: "Decision" })),
        ...(lessons.items || []).map((item) => ({ ...item, category: "Lesson" })),
        ...(research.items || []).map((item) => ({ ...item, category: "Research" }))
      ].sort((a, b) => String(b.createdAt || b.created_at || "").localeCompare(String(a.createdAt || a.created_at || "")));
      renderRecords(records, "Knowledge records");
    } else {
      const data = await api(config.endpoint);
      renderRecords(data.items || [], config.label || "Records");
    }
  } catch (error) {
    $("record-count").textContent = "Unavailable";
    $("data-list").textContent = error.message;
  }
}

async function getGitHubSessionStatus() {
  try {
    const response = await fetch("/auth/session", { credentials: "same-origin", cache: "no-store" });
    if (!response.ok) return { authenticated: false, canBootstrap: false };
    const session = await response.json();
    return {
      authenticated: session.authenticated === true,
      canBootstrap: session.canBootstrap === true,
    };
  } catch {
    return { authenticated: false, canBootstrap: false };
  }
}

async function refresh() {
  try {
    await api("/api/health");
    $("system-status").textContent = "API online";
    $("system-status").previousElementSibling.style.background = "var(--green)";
    const me = await api("/api/me");
    currentMember = me.member;
    $("sign-in-button").hidden = true;
    $("sign-out-button").hidden = !(await getGitHubSessionStatus()).authenticated;
    await refreshUnreadNotificationCount();
    $("new-task-button").disabled = false;
    setNotice("Workspace connected", "Your authenticated identity and active organization membership were verified.", "success");
    await openView(document.querySelector(".nav-item.active")?.dataset.view || "overview");
  } catch (error) {
    $("system-status").textContent = "Setup required";
    $("system-status").previousElementSibling.style.background = "var(--orange)";
    currentMember = null;
    const sessionStatus = await getGitHubSessionStatus();
    $("sign-in-button").hidden = sessionStatus.authenticated;
    $("sign-out-button").hidden = !sessionStatus.authenticated;
    $("bootstrap-button").hidden = !(error.code === "MEMBERSHIP_REQUIRED" && sessionStatus.canBootstrap);
    $("new-task-button").disabled = true;
    $("accept-invitation-button").hidden = error.code !== "MEMBERSHIP_REQUIRED";
    setNotice("Sign-in or workspace setup required", error.message, "error");
  }
}

document.querySelectorAll(".nav-item").forEach((button) => {
  button.addEventListener("click", () => openView(button.dataset.view));
});
$("refresh-button").addEventListener("click", refresh);
$("sign-out-button").addEventListener("click", async () => {
  try { await fetch("/auth/logout", { method: "POST", credentials: "same-origin", headers: { accept: "text/plain" } }); }
  finally { location.assign("/"); }
});
$("organization-settings-button").addEventListener("click", async () => {
  $("organization-settings-error").textContent = "";
  try {
    const data = await api("/api/organization");
    $("organization-name").value = data.organization.name || "";
    $("organization-revision").value = String(data.organization.revision || 1);
    $("organization-settings-dialog").showModal();
    $("organization-name").focus();
  } catch (error) {
    setNotice("Organization settings unavailable", error.message, "error");
  }
});
$("close-organization-settings").addEventListener("click", () => $("organization-settings-dialog").close());
$("cancel-organization-settings").addEventListener("click", () => $("organization-settings-dialog").close());
$("organization-settings-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("save-organization-settings");
  submit.disabled = true;
  $("organization-settings-error").textContent = "";
  try {
    const response = await fetch("/api/organization", {
      method: "PATCH",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        name: $("organization-name").value.trim(),
        expectedRevision: Number($("organization-revision").value)
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Organization settings could not be saved.");
    $("organization-revision").value = String(result.organization.revision);
    if (currentMember) currentMember.organizationName = result.organization.name;
    $("organization-settings-dialog").close();
    setNotice("Organization updated", "The organization profile name was saved.", "success");
  } catch (error) {
    $("organization-settings-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("automation-trigger").addEventListener("change", () => {
  $("automation-interval-field").hidden = $("automation-trigger").value !== "schedule";
});
$("new-automation-button").addEventListener("click", () => {
  $("automation-form-error").textContent = "";
  $("automation-form").reset();
  $("automation-dialog").showModal();
  $("automation-name").focus();
});
$("close-automation-dialog").addEventListener("click", () => $("automation-dialog").close());
$("cancel-automation-dialog").addEventListener("click", () => $("automation-dialog").close());
$("automation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-automation");
  submit.disabled = true;
  $("automation-form-error").textContent = "";
  try {
    const response = await fetch("/api/automations", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        name: $("automation-name").value.trim(),
        description: $("automation-description").value.trim(),
        triggerType: $("automation-trigger").value,
        triggerConfig: $("automation-trigger").value === "schedule"
          ? { intervalMinutes: Number($("automation-interval").value) }
          : {},
        actionConfig: {}
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Automation definition could not be saved.");
    $("automation-dialog").close();
    setNotice("Automation saved paused", "The definition is stored but no trigger or action is active.", "success");
    await openView("automation");
  } catch (error) {
    $("automation-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
let activeConversationId = null;
async function loadConversationParticipants() {
  if (!activeConversationId) return;
  const data = await api(`/api/conversations/${encodeURIComponent(activeConversationId)}/participants`);
  const list = $("conversation-participants");
  list.replaceChildren();
  $("conversation-participant-form").hidden = !["owner", "admin"].includes(currentMember?.role);
  if (!data.items?.length) { list.textContent = "No participants recorded."; return; }
  for (const participant of data.items) {
    const row = document.createElement("div"); row.className = "record-row";
    const detail = document.createElement("div"); const name = document.createElement("strong");
    name.textContent = participant.displayName || participant.email;
    const meta = document.createElement("small"); meta.textContent = `${participant.email} · ${participant.lastReadAt ? "Read" : "Not yet read"}`;
    detail.append(name, meta); row.append(detail);
    if (["owner", "admin"].includes(currentMember?.role)) {
      const remove = document.createElement("button"); remove.type = "button"; remove.className = "record-action reject";
      remove.dataset.participantRemove = participant.memberId; remove.textContent = "Remove"; row.append(remove);
    }
    list.append(row);
  }
}
async function loadConversationMessages() {
  if (!activeConversationId) return;
  const data = await api(`/api/conversations/${encodeURIComponent(activeConversationId)}/messages?limit=100`);
  const list = $("conversation-messages");
  list.replaceChildren();
  if (!data.items?.length) {
    const empty = document.createElement("p");
    empty.className = "empty-state";
    empty.textContent = "No messages yet. Start the conversation.";
    list.append(empty);
    return;
  }
  for (const message of data.items) {
    const item = document.createElement("article");
    item.className = `message-item ${message.senderType === "member" && message.senderId === currentMember?.id ? "mine" : ""}`;
    const meta = document.createElement("small");
    meta.textContent = `${message.senderType === "member" && message.senderId === currentMember?.id ? "You" : message.senderType} · ${message.createdAt || ""}`;
    const body = document.createElement("p");
    body.textContent = message.body || "";
    item.append(meta, body);
    list.append(item);
  }
  list.scrollTop = list.scrollHeight;
}
$("new-conversation-button").addEventListener("click", () => {
  $("conversation-create-error").textContent = "";
  $("conversation-create-form").reset();
  $("conversation-create-dialog").showModal();
  $("conversation-title").focus();
});
$("close-conversation-create").addEventListener("click", () => $("conversation-create-dialog").close());
$("cancel-conversation-create").addEventListener("click", () => $("conversation-create-dialog").close());
$("conversation-create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-conversation-create");
  submit.disabled = true;
  $("conversation-create-error").textContent = "";
  try {
    const response = await fetch("/api/conversations", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ title: $("conversation-title").value.trim() })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Conversation could not be created.");
    $("conversation-create-dialog").close();
    setNotice("Conversation created", "The internal conversation is ready for messages.", "success");
    await openView("messenger");
  } catch (error) {
    $("conversation-create-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("close-conversation").addEventListener("click", () => $("conversation-dialog").close());
$("conversation-participant-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("add-conversation-participant"); submit.disabled = true; $("conversation-participant-error").textContent = "";
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(activeConversationId)}/participants`, {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ memberId: $("conversation-participant-id").value.trim() })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Participant could not be added.");
    $("conversation-participant-id").value = "";
    await loadConversationParticipants();
  } catch (error) { $("conversation-participant-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("conversation-message-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!activeConversationId) return;
  const submit = $("send-conversation-message");
  submit.disabled = true;
  $("conversation-message-error").textContent = "";
  try {
    const response = await fetch(`/api/conversations/${encodeURIComponent(activeConversationId)}/messages`, {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ body: $("conversation-message").value.trim() })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Message could not be sent.");
    $("conversation-message").value = "";
    await loadConversationMessages();
  } catch (error) {
    $("conversation-message-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("data-list").addEventListener("click", async (event) => {
  const configure = event.target.closest("button[data-provider-credential]");
  if (configure) {
    $("provider-credential-form").reset();
    $("provider-credential-id").value = configure.dataset.providerCredential || "";
    $("provider-credential-error").textContent = "";
    $("provider-credential-dialog").showModal();
    $("provider-credential-secret").focus();
    return;
  }
  const revoke = event.target.closest("button[data-provider-credential-revoke]");
  if (revoke) {
    const providerId = revoke.dataset.providerCredentialRevoke;
    const credentialKind = revoke.dataset.credentialKind;
    if (!providerId || !credentialKind || !window.confirm(`Revoke the stored ${credentialKind} credential? This does not change provider activation.`)) return;
    revoke.disabled = true;
    try {
      const response = await fetch(`/api/providers/${encodeURIComponent(providerId)}/credentials/${encodeURIComponent(credentialKind)}`, {
        method: "DELETE", credentials: "same-origin", headers: { "accept": "application/json" }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Credential revocation failed.");
      setNotice("Credential revoked", "Stored ciphertext was erased. The provider remains disabled.", "success");
      await openView("providers");
    } catch (error) {
      setNotice("Credential revocation failed", error.message, "error");
      revoke.disabled = false;
    }
  }
});
$("close-provider-credential").addEventListener("click", () => $("provider-credential-dialog").close());
$("cancel-provider-credential").addEventListener("click", () => $("provider-credential-dialog").close());
$("provider-credential-dialog").addEventListener("close", () => $("provider-credential-form").reset());
$("provider-credential-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-provider-credential");
  submit.disabled = true;
  $("provider-credential-error").textContent = "";
  try {
    const providerId = $("provider-credential-id").value;
    const response = await fetch(`/api/providers/${encodeURIComponent(providerId)}/credentials`, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ credentialKind: $("provider-credential-kind").value, secret: $("provider-credential-secret").value })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Credential could not be encrypted and stored.");
    $("provider-credential-dialog").close();
    $("provider-credential-form").reset();
    setNotice("Credential stored encrypted", "The provider remains disabled; no connection or AI request was made.", "success");
    await openView("providers");
  } catch (error) {
    $("provider-credential-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("new-provider-button").addEventListener("click", () => {
  $("provider-form").reset(); $("provider-form-error").textContent = ""; $("provider-dialog").showModal();
});
$("close-provider-dialog").addEventListener("click", () => $("provider-dialog").close());
$("provider-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const submit = $("submit-provider"); submit.disabled = true; $("provider-form-error").textContent = "";
  try {
    const response = await fetch("/api/providers", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "accept": "application/json" }, body: JSON.stringify({ providerKey: $("provider-key").value.trim(), displayName: $("provider-display-name").value.trim() }) });
    const result = await response.json().catch(() => ({})); if (!response.ok) throw new Error(result?.error?.message || "Provider registration failed.");
    $("provider-dialog").close(); setNotice("Provider registered disabled", "No credentials were stored and free eligibility remains unverified.", "success"); await openView("providers");
  } catch (error) { $("provider-form-error").textContent = error.message; } finally { submit.disabled = false; }
});
$("close-model-dialog").addEventListener("click", () => $("model-dialog").close());
$("model-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const submit = $("submit-model"); submit.disabled = true; $("model-form-error").textContent = "";
  try {
    const providerId = $("model-provider-id").value;
    const response = await fetch(`/api/providers/${encodeURIComponent(providerId)}/models`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "accept": "application/json" }, body: JSON.stringify({ modelKey: $("model-key").value.trim(), displayName: $("model-display-name").value.trim(), maxOutputTokens: Number($("model-max-output").value) }) });
    const result = await response.json().catch(() => ({})); if (!response.ok) throw new Error(result?.error?.message || "Model registration failed.");
    $("model-dialog").close(); setNotice("Model registered disabled", "The model is not eligible or enabled for execution.", "success"); await openView("providers");
  } catch (error) { $("model-form-error").textContent = error.message; } finally { submit.disabled = false; }
});
$("new-mcp-server-button").addEventListener("click", () => {
  $("mcp-server-form").reset(); $("mcp-server-form-error").textContent = ""; $("mcp-server-dialog").showModal();
});
$("close-mcp-server-dialog").addEventListener("click", () => $("mcp-server-dialog").close());
$("mcp-server-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const submit = $("submit-mcp-server"); submit.disabled = true; $("mcp-server-form-error").textContent = "";
  try {
    const response = await fetch("/api/mcp/servers", { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "accept": "application/json" }, body: JSON.stringify({ name: $("mcp-server-name").value.trim(), endpoint: $("mcp-server-endpoint").value.trim() }) });
    const result = await response.json().catch(() => ({})); if (!response.ok) throw new Error(result?.error?.message || "MCP server registration failed.");
    $("mcp-server-dialog").close(); setNotice("MCP server registered disabled", "No network connection or external execution was initiated.", "success"); await openView("mcp");
  } catch (error) { $("mcp-server-form-error").textContent = error.message; } finally { submit.disabled = false; }
});
$("close-mcp-tool-dialog").addEventListener("click", () => $("mcp-tool-dialog").close());
$("mcp-tool-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const submit = $("submit-mcp-tool"); submit.disabled = true; $("mcp-tool-form-error").textContent = "";
  try {
    const schema = JSON.parse($("mcp-tool-schema").value || "{}");
    const serverId = $("mcp-tool-server-id").value;
    const response = await fetch(`/api/mcp/servers/${encodeURIComponent(serverId)}/tools`, { method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "accept": "application/json" }, body: JSON.stringify({ toolKey: $("mcp-tool-key").value.trim(), displayName: $("mcp-tool-display-name").value.trim(), schema }) });
    const result = await response.json().catch(() => ({})); if (!response.ok) throw new Error(result?.error?.message || "MCP tool registration failed.");
    $("mcp-tool-dialog").close(); setNotice("MCP tool registered disabled", "Tool execution remains disabled and approval-required.", "success"); await openView("mcp");
  } catch (error) { $("mcp-tool-form-error").textContent = error.message; } finally { submit.disabled = false; }
});
$("new-incident-button").addEventListener("click", () => {
  $("incident-form").reset();
  $("incident-form-error").textContent = "";
  $("incident-source").value = "manual";
  $("incident-dialog").showModal();
});
$("close-incident-dialog").addEventListener("click", () => $("incident-dialog").close());
$("incident-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-incident");
  submit.disabled = true;
  $("incident-form-error").textContent = "";
  try {
    const response = await fetch("/api/incidents", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        title: $("incident-title").value.trim(),
        severity: $("incident-severity").value,
        source: $("incident-source").value.trim(),
        details: $("incident-details").value.trim()
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Incident could not be created.");
    $("incident-dialog").close();
    setNotice("Incident recorded", "The incident is now tracked in the workspace.", "success");
    await openView("incidents");
  } catch (error) {
    $("incident-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
async function loadAgentCapabilities() {
  const agentId = $("agent-capabilities-id").value;
  const data = await api(`/api/agents/${encodeURIComponent(agentId)}/capabilities`);
  const list = $("agent-capabilities-list"); list.replaceChildren();
  if (!data.items?.length) { list.textContent = "No capabilities granted."; return; }
  for (const item of data.items) {
    const row = document.createElement("article"); row.className = "record-row";
    const title = document.createElement("strong"); title.textContent = item.capability; row.append(title);
    const remove = document.createElement("button"); remove.type = "button"; remove.className = "record-action reject";
    remove.dataset.capabilityRemove = item.id; remove.textContent = "Revoke"; row.append(remove);
    list.append(row);
  }
}
$("close-agent-capabilities").addEventListener("click", () => $("agent-capabilities-dialog").close());
$("agent-capabilities-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const submit = $("add-agent-capability"); submit.disabled = true; $("agent-capabilities-error").textContent = "";
  try {
    const agentId = $("agent-capabilities-id").value;
    const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/capabilities`, {
      method: "POST", credentials: "same-origin", headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ capability: $("agent-capability-key").value })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Capability could not be granted.");
    await loadAgentCapabilities();
  } catch (error) { $("agent-capabilities-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("close-agent-instructions").addEventListener("click", () => $("agent-instructions-dialog").close());
$("agent-instructions-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("save-agent-instructions");
  submit.disabled = true;
  $("agent-instructions-error").textContent = "";
  try {
    const agentId = $("agent-instructions-id").value;
    const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/instructions`, {
      method: "PATCH", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        instructions: $("agent-instructions-text").value.trim(),
        expectedUpdatedAt: $("agent-instructions-updated-at").value
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Agent instructions could not be saved.");
    $("agent-instructions-updated-at").value = result.agent.updatedAt;
    $("agent-instructions-dialog").close();
    setNotice("Agent instructions saved", "A new revision was recorded. The agent remains inactive.", "success");
    await openView("workforce");
  } catch (error) {
    $("agent-instructions-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("new-invitation-button").addEventListener("click", () => {
  $("invitation-form").reset();
  $("invitation-form-error").textContent = "";
  $("invitation-result").hidden = true;
  $("invitation-result").replaceChildren();
  $("invitation-dialog").showModal();
  $("invitation-email").focus();
});
$("close-invitation-dialog").addEventListener("click", () => $("invitation-dialog").close());
$("invitation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-invitation");
  submit.disabled = true;
  $("invitation-form-error").textContent = "";
  $("invitation-result").hidden = true;
  try {
    const response = await fetch("/api/invitations", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ email: $("invitation-email").value.trim(), role: $("invitation-role").value })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Invitation could not be created.");
    const panel = $("invitation-result");
    panel.replaceChildren();
    const label = document.createElement("p");
    label.textContent = `Invitation created for ${result.invitation.email}. Copy this one-time token and share it securely:`;
    const token = document.createElement("textarea");
    token.readOnly = true;
    token.rows = 3;
    token.value = result.token;
    token.setAttribute("aria-label", "One-time invitation token");
    panel.append(label, token);
    panel.hidden = false;
    $("invitation-email").value = "";
    setNotice("Invitation created", "The token is displayed once. The invited person must sign in with the matching email to accept.", "success");
    await openView("administration");
  } catch (error) {
    $("invitation-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("new-project-button").addEventListener("click", () => {
  $("project-form-error").textContent = "";
  $("project-form").reset();
  $("project-id").value = "";
  $("project-revision").value = "";
  $("project-dialog-title").textContent = "Create a project";
  $("submit-project").textContent = "Create project";
  $("project-dialog").showModal();
  $("project-name").focus();
});
$("close-project-dialog").addEventListener("click", () => $("project-dialog").close());
$("cancel-project-dialog").addEventListener("click", () => $("project-dialog").close());
$("project-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-project");
  submit.disabled = true;
  $("project-form-error").textContent = "";
  try {
    const projectId = $("project-id").value;
    const isEditing = Boolean(projectId);
    const response = await fetch(isEditing ? `/api/projects/${encodeURIComponent(projectId)}` : "/api/projects", {
      method: isEditing ? "PATCH" : "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        name: $("project-name").value.trim(),
        description: $("project-description").value.trim(),
        status: $("project-status").value,
        ...(isEditing ? { expectedRevision: Number($("project-revision").value) } : {})
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Project could not be created.");
    $("project-dialog").close();
    $("project-form").reset();
    setNotice(isEditing ? "Project updated" : "Project created", isEditing ? "The project changes were saved." : "The project is saved in planning status.", "success");
    $("project-id").value = "";
    $("project-revision").value = "";
    await openView("projects");
  } catch (error) {
    $("project-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("knowledge-search-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const query = $("knowledge-search-query").value.trim();
  if (query.length < 2) return;
  const submit = $("knowledge-search-submit");
  submit.disabled = true;
  try {
    const data = await api(`/api/knowledge/search?q=${encodeURIComponent(query)}`);
    renderRecords(data.items || [], "Search results");
  } catch (error) {
    $("record-count").textContent = "Search unavailable";
    $("data-list").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
function openRecordDialog(type) {
  const isDecision = type === "decision";
  const dialog = $(isDecision ? "decision-dialog" : "lesson-dialog");
  const form = $(isDecision ? "decision-form" : "lesson-form");
  $(isDecision ? "decision-form-error" : "lesson-form-error").textContent = "";
  form.reset();
  dialog.showModal();
  $(isDecision ? "decision-title" : "lesson-title").focus();
}
$("new-decision-button").addEventListener("click", () => openRecordDialog("decision"));
$("new-lesson-button").addEventListener("click", () => openRecordDialog("lesson"));
for (const type of ["decision", "lesson"]) {
  const isDecision = type === "decision";
  const dialogId = isDecision ? "decision-dialog" : "lesson-dialog";
  const formId = isDecision ? "decision-form" : "lesson-form";
  const errorId = isDecision ? "decision-form-error" : "lesson-form-error";
  const submitId = isDecision ? "submit-decision" : "submit-lesson";
  const endpoint = isDecision ? "/api/decisions" : "/api/lessons";
  $(isDecision ? "close-decision-dialog" : "close-lesson-dialog").addEventListener("click", () => $(dialogId).close());
  $(isDecision ? "cancel-decision-dialog" : "cancel-lesson-dialog").addEventListener("click", () => $(dialogId).close());
  $(formId).addEventListener("submit", async (event) => {
    event.preventDefault();
    const submit = $(submitId);
    submit.disabled = true;
    $(errorId).textContent = "";
    const payload = {
      title: $(isDecision ? "decision-title" : "lesson-title").value.trim(),
      ...(isDecision
        ? { decision: $("decision-text").value.trim(), rationale: $("decision-rationale").value.trim() }
        : { lesson: $("lesson-text").value.trim() })
    };
    try {
      const response = await fetch(endpoint, {
        method: "POST", credentials: "same-origin",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify(payload)
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || `Could not save ${type}.`);
      $(dialogId).close();
      setNotice(isDecision ? "Decision saved" : "Lesson saved", "The record was added to the organization knowledge base.", "success");
      await openView("knowledge");
    } catch (error) {
      $(errorId).textContent = error.message;
    } finally {
      submit.disabled = false;
    }
  });
}
$("new-research-button").addEventListener("click", () => {
  $("research-form").reset(); $("research-form-error").textContent = ""; $("research-dialog").showModal();
});
$("close-research-dialog").addEventListener("click", () => $("research-dialog").close());
$("research-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-research"); submit.disabled = true; $("research-form-error").textContent = "";
  try {
    const visibility = $("research-visibility").value;
    const projectId = $("research-project-id").value.trim();
    if (visibility === "project" && !projectId) throw new Error("Enter a project ID for project visibility.");
    const response = await fetch("/api/research", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        title: $("research-title").value.trim(), summary: $("research-summary").value.trim(),
        sourceUrl: $("research-source-url").value.trim() || null, sourceLabel: $("research-source-label").value.trim(),
        visibility, ...(visibility === "project" ? { projectId } : {})
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Research record could not be saved.");
    $("research-dialog").close(); setNotice("Research saved", "The research record was added with its visibility and source metadata.", "success"); await openView("knowledge");
  } catch (error) { $("research-form-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("new-knowledge-button").addEventListener("click", async () => {
  $("knowledge-form-error").textContent = "";
  const projectSelect = $("knowledge-project-id");
  projectSelect.replaceChildren();
  const placeholder = document.createElement("option");
  placeholder.value = "";
  placeholder.textContent = "Select a project…";
  projectSelect.append(placeholder);
  try {
    const data = await api("/api/projects");
    for (const project of data.items || []) {
      const option = document.createElement("option");
      option.value = project.id;
      option.textContent = project.name;
      projectSelect.append(option);
    }
  } catch (error) {
    $("knowledge-form-error").textContent = error.message;
  }
  projectSelect.disabled = $("knowledge-visibility").value !== "project";
  projectSelect.required = $("knowledge-visibility").value === "project";
  $("knowledge-dialog").showModal();
  $("knowledge-title").focus();
});
$("knowledge-visibility").addEventListener("change", () => {
  const projectSelect = $("knowledge-project-id");
  const projectVisibility = $("knowledge-visibility").value === "project";
  projectSelect.disabled = !projectVisibility;
  projectSelect.required = projectVisibility;
});
$("close-knowledge-dialog").addEventListener("click", () => $("knowledge-dialog").close());
$("cancel-knowledge-dialog").addEventListener("click", () => $("knowledge-dialog").close());
$("knowledge-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-knowledge");
  submit.disabled = true;
  $("knowledge-form-error").textContent = "";
  try {
    const response = await fetch("/api/knowledge", {
      method: "POST",
      credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        title: $("knowledge-title").value.trim(),
        content: $("knowledge-content").value.trim(),
        category: $("knowledge-category").value.trim(),
        visibility: $("knowledge-visibility").value,
        projectId: $("knowledge-visibility").value === "project" ? $("knowledge-project-id").value : null,
        sourceUrl: $("knowledge-source-url").value.trim() || null
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Knowledge could not be saved.");
    $("knowledge-dialog").close();
    $("knowledge-form").reset();
    $("knowledge-category").value = "general";
    setNotice("Knowledge saved", "The document was added to the Shared Brain.", "success");
    await openView("knowledge");
  } catch (error) {
    $("knowledge-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
async function loadProjectMilestones() {
  const projectId = $("milestones-project-id").value;
  if (!projectId) return;
  const list = $("milestones-list");
  list.textContent = "Loading milestones…";
  try {
    const data = await api(`/api/projects/${encodeURIComponent(projectId)}/milestones`);
    list.replaceChildren();
    if (!data.items?.length) {
      const empty = document.createElement("p");
      empty.className = "empty-state";
      empty.textContent = "No milestones have been added to this project.";
      list.append(empty);
      return;
    }
    for (const milestone of data.items) {
      const row = document.createElement("article");
      row.className = "record-row";
      const detail = document.createElement("div");
      const title = document.createElement("strong");
      title.textContent = milestone.title;
      const description = document.createElement("small");
      description.textContent = [milestone.description, milestone.dueAt ? `Due ${milestone.dueAt}` : ""].filter(Boolean).join(" · ");
      detail.append(title, description);
      const status = document.createElement("select");
      status.className = "milestone-status";
      status.setAttribute("aria-label", `Status for ${milestone.title}`);
      for (const value of ["planned", "in_progress", "blocked", "completed", "cancelled"]) {
        const option = document.createElement("option");
        option.value = value;
        option.textContent = value.replace("_", " ");
        option.selected = value === milestone.status;
        status.append(option);
      }
      status.dataset.milestoneId = milestone.id;
      row.append(detail, status);
      list.append(row);
    }
  } catch (error) {
    list.textContent = error.message;
  }
}
$("close-milestones-dialog").addEventListener("click", () => $("milestones-dialog").close());
$("milestone-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const projectId = $("milestones-project-id").value;
  const submit = $("submit-milestone");
  submit.disabled = true;
  $("milestone-form-error").textContent = "";
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent(projectId)}/milestones`, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({
        title: $("milestone-title").value.trim(),
        description: $("milestone-description").value.trim(),
        dueAt: $("milestone-due-at").value || null
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Milestone could not be created.");
    $("milestone-form").reset();
    setNotice("Milestone added", "The project milestone was saved.", "success");
    await loadProjectMilestones();
  } catch (error) {
    $("milestone-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("milestones-list").addEventListener("change", async (event) => {
  if (!(event.target instanceof HTMLSelectElement) || !event.target.dataset.milestoneId) return;
  const select = event.target;
  select.disabled = true;
  try {
    const response = await fetch(`/api/projects/${encodeURIComponent($("milestones-project-id").value)}/milestones/${encodeURIComponent(select.dataset.milestoneId)}`, {
      method: "PATCH", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ status: select.value })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Milestone status could not be updated.");
    setNotice("Milestone updated", "The milestone status was saved.", "success");
  } catch (error) {
    setNotice("Milestone update failed", error.message, "error");
    await loadProjectMilestones();
  } finally {
    select.disabled = false;
  }
});

$("data-list").addEventListener("change", async (event) => {
  if (!(event.target instanceof HTMLSelectElement) || !event.target.dataset.memberRole) return;
  const select = event.target;
  const memberId = select.dataset.memberRole;
  select.disabled = true;
  try {
    const response = await fetch(`/api/members/${encodeURIComponent(memberId)}`, {
      method: "PATCH", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ role: select.value })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Member role could not be updated.");
    setNotice("Member role updated", `The member now has the ${select.value} role.`, "success");
    await openView("administration");
  } catch (error) {
    setNotice("Role update failed", error.message, "error");
    select.disabled = false;
  }
});
$("data-list").addEventListener("click", async (event) => {
  if (!(event.target instanceof Element)) return;
  const conversationButton = event.target.closest("button[data-conversation-open]");
  if (conversationButton) {
    activeConversationId = conversationButton.dataset.conversationOpen || null;
    $("conversation-dialog-title").textContent = conversationButton.dataset.conversationTitle || "Conversation";
    $("conversation-message-error").textContent = "";
    $("conversation-messages").textContent = "Loading messages…";
    $("conversation-dialog").showModal();
    try { await Promise.all([loadConversationMessages(), loadConversationParticipants()]); }
    catch (error) { $("conversation-messages").textContent = error.message; $("conversation-participants").textContent = error.message; }
    return;
  }
  const automationHistoryButton = event.target.closest("button[data-automation-runs]");
  if (automationHistoryButton) {
    const automationId = automationHistoryButton.dataset.automationRuns;
    automationHistoryButton.disabled = true;
    try {
      const data = await api(`/api/automations/${encodeURIComponent(automationId)}/runs?limit=25`);
      const summary = (data.items || []).map((run) =>
        [run.status, run.createdAt, run.resultSummary, run.errorCode ? `Error: ${run.errorCode}` : ""].filter(Boolean).join(" · ")
      );
      const meta = automationHistoryButton.parentElement?.querySelector("small");
      if (meta) meta.textContent = summary.length ? summary.join(" | ") : "No execution history. Automation runtime is not enabled.";
      automationHistoryButton.textContent = "Refresh history";
    } catch (error) {
      const meta = automationHistoryButton.parentElement?.querySelector("small");
      if (meta) meta.textContent = error.message;
    } finally {
      automationHistoryButton.disabled = false;
    }
    return;
  }
  const removeParticipant = event.target.closest("button[data-participant-remove]");
  if (removeParticipant) {
    const memberId = removeParticipant.dataset.participantRemove;
    removeParticipant.disabled = true;
    try {
      const response = await fetch(`/api/conversations/${encodeURIComponent(activeConversationId)}/participants/${encodeURIComponent(memberId)}`, {
        method: "DELETE", credentials: "same-origin", headers: { "accept": "application/json" }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Participant could not be removed.");
      await loadConversationParticipants();
    } catch (error) { setNotice("Participant removal failed", error.message, "error"); removeParticipant.disabled = false; }
    return;
  }
  const dependencyRemove = event.target.closest("button[data-dependency-remove]");
  if (dependencyRemove) {
    const dependencyId = dependencyRemove.dataset.dependencyRemove;
    const taskId = $("task-detail-id").value;
    dependencyRemove.disabled = true;
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/dependencies/${encodeURIComponent(dependencyId)}`, {
        method: "DELETE", credentials: "same-origin", headers: { "accept": "application/json" }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Task dependency could not be removed.");
      const data = await api(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`);
      $("task-dependency-list").replaceChildren();
      for (const item of data.items || []) {
        const row = document.createElement("article"); row.className = "record-row";
        const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.title;
        const meta = document.createElement("small"); meta.textContent = `Task ID: ${item.id} · ${item.status}`;
        detail.append(title, meta); row.append(detail);
        const remove = document.createElement("button"); remove.type = "button"; remove.className = "record-action reject";
        remove.dataset.dependencyRemove = item.id; remove.textContent = "Remove"; row.append(remove);
        $("task-dependency-list").append(row);
      }
      if (!data.items?.length) $("task-dependency-list").textContent = "No dependencies recorded.";
    } catch (error) { setNotice("Dependency removal failed", error.message, "error"); dependencyRemove.disabled = false; }
    return;
  }
  const taskDetailButton = event.target.closest("button[data-task-detail]");
  if (taskDetailButton) {
    const taskId = taskDetailButton.dataset.taskDetail;
    $("task-detail-id").value = taskId || "";
    $("task-assign-form").hidden = !["owner", "admin", "manager"].includes(currentMember?.role);
    $("task-assign-error").textContent = "";
    try {
      const agents = await api("/api/agents");
      const select = $("task-assignee"); select.replaceChildren();
      const unassigned = document.createElement("option"); unassigned.value = ""; unassigned.textContent = "Unassigned"; select.append(unassigned);
      for (const agent of agents.items || []) {
        const option = document.createElement("option"); option.value = agent.id; option.textContent = `${agent.name} · ${agent.status}`; select.append(option);
      }
      select.value = taskDetailButton.dataset.taskAssignedAgent || "";
    } catch (error) { $("task-assign-error").textContent = error.message; }
    $("task-artifact-error").textContent = "";
    $("task-artifact-form").reset();
    $("task-artifact-form").hidden = !["owner", "admin", "manager", "member"].includes(currentMember?.role);
    $("task-dependency-form").hidden = !["owner", "admin", "manager", "member"].includes(currentMember?.role);
    $("task-dependency-error").textContent = "";
    $("task-artifact-list").textContent = "Loading artifacts…";
    $("task-event-list").textContent = "Loading task history…";
    $("task-attempt-list").textContent = "Loading attempts…";
    $("task-detail-title").textContent = "Task details";
    $("task-detail-dialog").showModal();
    try {
      const [artifacts, events, dependencies, attempts] = await Promise.all([
        api(`/api/tasks/${encodeURIComponent(taskId)}/artifacts`),
        api(`/api/tasks/${encodeURIComponent(taskId)}/events`),
        api(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`),
        api(`/api/tasks/${encodeURIComponent(taskId)}/attempts`)
      ]);
      $("task-artifact-list").replaceChildren();
      for (const item of artifacts.items || []) {
        const row = document.createElement("article"); row.className = "record-row";
        const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.name;
        const meta = document.createElement("small"); meta.textContent = `${item.artifactType} · SHA-256 ${item.contentSha256}`;
        const content = document.createElement("p"); content.textContent = item.textContent || "";
        detail.append(title, meta, content); row.append(detail); $("task-artifact-list").append(row);
      }
      if (!artifacts.items?.length) $("task-artifact-list").textContent = "No artifacts recorded.";
      $("task-dependency-list").replaceChildren();
      for (const item of dependencies.items || []) {
        const row = document.createElement("article"); row.className = "record-row";
        const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.title;
        const meta = document.createElement("small"); meta.textContent = `Task ID: ${item.id} · ${item.status}`;
        detail.append(title, meta); row.append(detail);
        if (["owner", "admin", "manager", "member"].includes(currentMember?.role)) {
          const remove = document.createElement("button"); remove.type = "button"; remove.className = "record-action reject";
          remove.dataset.dependencyRemove = item.id; remove.textContent = "Remove"; row.append(remove);
        }
        $("task-dependency-list").append(row);
      }
      if (!dependencies.items?.length) $("task-dependency-list").textContent = "No dependencies recorded.";
      $("task-event-list").replaceChildren();
      for (const item of events.items || []) {
        const row = document.createElement("article"); row.className = "record-row";
        const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.eventType;
        const meta = document.createElement("small"); meta.textContent = [item.fromStatus, item.toStatus, item.reason, item.createdAt].filter(Boolean).join(" · ");
        detail.append(title, meta); row.append(detail); $("task-event-list").append(row);
      }
      if (!events.items?.length) $("task-event-list").textContent = "No task events recorded.";
      $("task-attempt-list").replaceChildren();
      for (const item of attempts.attempts || []) {
        const row = document.createElement("article"); row.className = "record-row";
        const detail = document.createElement("div");
        const title = document.createElement("strong"); title.textContent = `Attempt ${item.attemptNumber} · ${item.status}`;
        const meta = document.createElement("small");
        meta.textContent = [item.workerId ? `Worker: ${item.workerId}` : "", item.startedAt, item.finishedAt, item.errorCode, item.errorMessage].filter(Boolean).join(" · ");
        detail.append(title, meta); row.append(detail); $("task-attempt-list").append(row);
      }
      if (!attempts.attempts?.length) $("task-attempt-list").textContent = "No execution attempts recorded. Draft tasks have not been run.";
    } catch (error) {
      $("task-artifact-list").textContent = error.message;
      $("task-event-list").textContent = error.message;
    }
    return;
  }
  const notificationRead = event.target.closest("button[data-notification-read]");
  if (notificationRead) {
    const id = notificationRead.dataset.notificationRead;
    notificationRead.disabled = true;
    try {
      const response = await fetch(`/api/notifications/${encodeURIComponent(id)}/read`, { method: "POST", credentials: "same-origin", headers: { "accept": "application/json" } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Notification could not be marked read.");
      await openView("notifications");
      await refreshUnreadNotificationCount();
    } catch (error) {
      setNotice("Notification update failed", error.message, "error");
      notificationRead.disabled = false;
    }
    return;
  }
  const providerButton = event.target.closest("button[data-provider-models]");
  if (providerButton) {
    $("model-form").reset(); $("model-form-error").textContent = "";
    $("model-provider-id").value = providerButton.dataset.providerModels || "";
    $("model-dialog").showModal(); $("model-key").focus(); return;
  }
  const mcpToolsButton = event.target.closest("button[data-mcp-tools]");
  if (mcpToolsButton) {
    $("mcp-tool-form").reset(); $("mcp-tool-form-error").textContent = "";
    $("mcp-tool-server-id").value = mcpToolsButton.dataset.mcpTools || "";
    $("mcp-tool-schema").value = "{}";
    $("mcp-tool-dialog").showModal(); $("mcp-tool-key").focus(); return;
  }
  const incidentAction = event.target.closest("button[data-incident-status]");
  if (incidentAction) {
    const id = incidentAction.dataset.incidentId;
    const status = incidentAction.dataset.incidentStatus;
    incidentAction.disabled = true;
    try {
      const response = await fetch(`/api/incidents/${encodeURIComponent(id) }`, {
        method: "PATCH", credentials: "same-origin",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify({ status })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Incident status could not be updated.");
      setNotice("Incident updated", `Incident status: ${status}.`, "success");
      await openView("incidents");
    } catch (error) {
      setNotice("Incident update failed", error.message, "error");
      incidentAction.disabled = false;
    }
    return;
  }
  const capabilityRemove = event.target.closest("button[data-capability-remove]");
  if (capabilityRemove) {
    const agentId = $("agent-capabilities-id").value;
    const capabilityId = capabilityRemove.dataset.capabilityRemove;
    capabilityRemove.disabled = true;
    try {
      const response = await fetch(`/api/agents/${encodeURIComponent(agentId)}/capabilities/${encodeURIComponent(capabilityId)}`, { method: "DELETE", credentials: "same-origin", headers: { "accept": "application/json" } });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Capability could not be revoked.");
      await loadAgentCapabilities();
    } catch (error) { $("agent-capabilities-error").textContent = error.message; capabilityRemove.disabled = false; }
    return;
  }
  const agentCapabilitiesButton = event.target.closest("button[data-agent-capabilities]");
  if (agentCapabilitiesButton) {
    $("agent-capabilities-id").value = agentCapabilitiesButton.dataset.agentCapabilities || "";
    $("agent-capabilities-error").textContent = "";
    $("agent-capabilities-dialog").showModal();
    await loadAgentCapabilities();
    return;
  }
  const agentInstructionsButton = event.target.closest("button[data-agent-instructions]");
  if (agentInstructionsButton) {
    const agentId = agentInstructionsButton.dataset.agentInstructions;
    $("agent-instructions-error").textContent = "";
    try {
      const data = await api(`/api/agents/${encodeURIComponent(agentId)}/instructions`);
      $("agent-instructions-id").value = data.agent.id;
      $("agent-instructions-updated-at").value = data.agent.updatedAt;
      $("agent-instructions-title").textContent = `${data.agent.name} instructions`;
      $("agent-instructions-text").value = data.agent.instructions || "";
      $("agent-instructions-dialog").showModal();
    } catch (error) {
      setNotice("Agent instructions unavailable", error.message, "error");
    }
    return;
  }
  const memberStatusButton = event.target.closest("button[data-member-status]");
  if (memberStatusButton) {
    const memberId = memberStatusButton.dataset.memberId;
    const status = memberStatusButton.dataset.memberStatus;
    memberStatusButton.disabled = true;
    try {
      const response = await fetch(`/api/members/${encodeURIComponent(memberId)}`, {
        method: "PATCH", credentials: "same-origin",
        headers: { "content-type": "application/json", "accept": "application/json" },
        body: JSON.stringify({ status })
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Member status could not be updated.");
      setNotice("Membership updated", `Member status: ${status}.`, "success");
      await openView("administration");
    } catch (error) {
      setNotice("Membership update failed", error.message, "error");
      memberStatusButton.disabled = false;
    }
    return;
  }
  const revokeInvitation = event.target.closest("button[data-invitation-revoke]");
  if (revokeInvitation) {
    const invitationId = revokeInvitation.dataset.invitationRevoke;
    if (!invitationId || !window.confirm("Revoke this pending invitation?")) return;
    revokeInvitation.disabled = true;
    try {
      const response = await fetch(`/api/invitations/${encodeURIComponent(invitationId)}`, {
        method: "DELETE", credentials: "same-origin", headers: { "accept": "application/json" }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Invitation could not be revoked.");
      setNotice("Invitation revoked", "The invitation token can no longer be accepted.", "success");
      await openView("administration");
    } catch (error) {
      setNotice("Invitation revocation failed", error.message, "error");
      revokeInvitation.disabled = false;
    }
    return;
  }
  const milestoneButton = event.target.closest("button[data-project-milestones]");
  if (milestoneButton) {
    $("milestones-project-id").value = milestoneButton.dataset.projectMilestones || "";
    $("milestone-form").reset();
    $("milestone-form-error").textContent = "";
    $("milestones-dialog").showModal();
    await loadProjectMilestones();
    return;
  }
  const projectEditButton = event.target.closest("button[data-project-edit]");
  if (projectEditButton) {
    $("project-id").value = projectEditButton.dataset.projectEdit || "";
    $("project-revision").value = projectEditButton.dataset.projectRevision || "1";
    $("project-name").value = projectEditButton.dataset.projectName || "";
    $("project-description").value = projectEditButton.dataset.projectDescription || "";
    $("project-status").value = projectEditButton.dataset.projectStatus || "planning";
    $("project-dialog-title").textContent = "Edit project";
    $("submit-project").textContent = "Save changes";
    $("project-form-error").textContent = "";
    $("project-dialog").showModal();
    $("project-name").focus();
    return;
  }
  const cancelButton = event.target.closest("button[data-task-cancel]");
  if (cancelButton) {
    const taskId = cancelButton.dataset.taskCancel;
    if (!taskId || !window.confirm("Cancel this task? This cannot be undone.")) return;
    cancelButton.disabled = true;
    try {
      const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/cancel`, {
        method: "POST",
        credentials: "same-origin",
        headers: { "accept": "application/json" }
      });
      const result = await response.json().catch(() => ({}));
      if (!response.ok) throw new Error(result?.error?.message || "Task cancellation failed.");
      setNotice("Task cancelled", "The task was marked cancelled. No agent execution was started.", "success");
      await openView("tasks");
    } catch (error) {
      setNotice("Task cancellation failed", error.message, "error");
      cancelButton.disabled = false;
    }
    return;
  }
  const button = event.target.closest("button[data-approval-action]");
  if (!button) return;
  $("approval-id").value = button.dataset.approvalId || "";
  $("approval-decision").value = button.dataset.approvalAction || "";
  $("approval-action-summary").textContent = `You are about to ${button.dataset.approvalAction} this request. This records an owner decision only; it does not execute the underlying action.`;
  $("approval-form-error").textContent = "";
  $("approval-dialog").showModal();
});
$("close-approval-dialog").addEventListener("click", () => $("approval-dialog").close());
$("cancel-approval-dialog").addEventListener("click", () => $("approval-dialog").close());
$("approval-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-approval");
  submit.disabled = true;
  $("approval-form-error").textContent = "";
  try {
    const id = $("approval-id").value;
    const response = await fetch(`/api/approvals/${encodeURIComponent(id)}/decision`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      credentials: "same-origin",
      body: JSON.stringify({
        decision: $("approval-decision").value,
        reason: $("approval-reason").value.trim()
      })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "The approval decision could not be saved.");
    $("approval-dialog").close();
    $("approval-form").reset();
    setNotice("Owner decision recorded", "The approval record was updated. The underlying action was not executed.", "success");
    await openView("approvals");
  } catch (error) {
    $("approval-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("accept-invitation-button").addEventListener("click", () => {
  $("accept-invitation-error").textContent = "";
  $("accept-invitation-form").reset();
  $("accept-invitation-dialog").showModal();
  $("accept-invitation-token").focus();
});
$("close-accept-invitation").addEventListener("click", () => $("accept-invitation-dialog").close());
$("accept-invitation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-accept-invitation");
  submit.disabled = true;
  $("accept-invitation-error").textContent = "";
  try {
    const response = await fetch("/api/invitations/accept", {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ token: $("accept-invitation-token").value.trim() })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Invitation could not be accepted.");
    $("accept-invitation-dialog").close();
    $("accept-invitation-button").hidden = true;
    setNotice("Invitation accepted", "Your organization membership is active. Loading the workspace…", "success");
    await refresh();
  } catch (error) {
    $("accept-invitation-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});
$("bootstrap-button").addEventListener("click", async () => {
  const button = $("bootstrap-button");
  button.disabled = true;
  try {
    const response = await fetch("/api/bootstrap", {
      method: "POST",
      credentials: "same-origin",
      headers: { "accept": "application/json" }
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Workspace initialization failed.");
    button.hidden = true;
    setNotice("aûXQént AI Office initialized", "The owner workspace and inactive agent roster were created. No AI or external tools were activated.", "success");
    await refresh();
  } catch (error) {
    setNotice("Workspace initialization blocked", error.message, "error");
  } finally {
    button.disabled = false;
  }
});
$("task-assign-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-task-assign"); submit.disabled = true; $("task-assign-error").textContent = "";
  try {
    const taskId = $("task-detail-id").value;
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/assign`, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ agentId: $("task-assignee").value || null })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Task assignment could not be saved.");
    setNotice("Task assignment saved", "The task remains in draft status; no agent execution was started.", "success");
    await openView("tasks");
  } catch (error) { $("task-assign-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("task-dependency-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-task-dependencies"); submit.disabled = true; $("task-dependency-error").textContent = "";
  try {
    const dependencyIds = [...new Set($("task-dependency-ids").value.split(",").map((value) => value.trim()).filter(Boolean))];
    if (!dependencyIds.length) throw new Error("Enter at least one dependency task ID.");
    const taskId = $("task-detail-id").value;
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ dependencyIds })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Task dependencies could not be saved.");
    $("task-dependency-ids").value = "";
    const data = await api(`/api/tasks/${encodeURIComponent(taskId)}/dependencies`);
    $("task-dependency-list").replaceChildren();
    for (const item of data.items || []) {
      const row = document.createElement("article"); row.className = "record-row";
      const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.title;
      const meta = document.createElement("small"); meta.textContent = `Task ID: ${item.id} · ${item.status}`;
      detail.append(title, meta); row.append(detail); $("task-dependency-list").append(row);
    }
    if (!data.items?.length) $("task-dependency-list").textContent = "No dependencies recorded.";
    setNotice("Task dependencies saved", "The dependency graph passed cycle and project checks.", "success");
  } catch (error) { $("task-dependency-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("close-task-detail").addEventListener("click", () => $("task-detail-dialog").close());
$("task-artifact-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-task-artifact"); submit.disabled = true; $("task-artifact-error").textContent = "";
  try {
    const taskId = $("task-detail-id").value;
    const response = await fetch(`/api/tasks/${encodeURIComponent(taskId)}/artifacts`, {
      method: "POST", credentials: "same-origin",
      headers: { "content-type": "application/json", "accept": "application/json" },
      body: JSON.stringify({ artifactType: "text", name: $("task-artifact-name").value.trim(), textContent: $("task-artifact-content").value, provenance: { source: "member-entered", createdAt: new Date().toISOString() } })
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Task artifact could not be saved.");
    $("task-artifact-form").reset();
    setNotice("Task artifact saved", "The content hash and provenance metadata were recorded.", "success");
    const [artifacts, events] = await Promise.all([api(`/api/tasks/${encodeURIComponent(taskId)}/artifacts`), api(`/api/tasks/${encodeURIComponent(taskId)}/events`)]);
    $("task-artifact-list").replaceChildren();
    for (const item of artifacts.items || []) {
      const row = document.createElement("article"); row.className = "record-row";
      const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.name;
      const meta = document.createElement("small"); meta.textContent = `${item.artifactType} · SHA-256 ${item.contentSha256}`;
      const content = document.createElement("p"); content.textContent = item.textContent || "";
      detail.append(title, meta, content); row.append(detail); $("task-artifact-list").append(row);
    }
    $("task-event-list").replaceChildren();
    for (const item of events.items || []) {
      const row = document.createElement("article"); row.className = "record-row";
      const detail = document.createElement("div"); const title = document.createElement("strong"); title.textContent = item.eventType;
      const meta = document.createElement("small"); meta.textContent = [item.fromStatus, item.toStatus, item.reason, item.createdAt].filter(Boolean).join(" · ");
      detail.append(title, meta); row.append(detail); $("task-event-list").append(row);
    }
  } catch (error) { $("task-artifact-error").textContent = error.message; }
  finally { submit.disabled = false; }
});
$("new-task-button").addEventListener("click", () => {
  $("task-form-error").textContent = "";
  $("task-dialog").showModal();
  $("task-title").focus();
});
$("close-task-dialog").addEventListener("click", () => $("task-dialog").close());
$("cancel-task-dialog").addEventListener("click", () => $("task-dialog").close());
$("task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("submit-task");
  submit.disabled = true;
  $("task-form-error").textContent = "";
  const payload = {
    title: $("task-title").value.trim(),
    description: $("task-description").value.trim(),
    priority: Number($("task-priority").value)
  };
  try {
    const response = await fetch("/api/tasks", {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "idempotency-key": crypto.randomUUID()
      },
      credentials: "same-origin",
      body: JSON.stringify(payload)
    });
    const result = await response.json().catch(() => ({}));
    if (!response.ok) throw new Error(result?.error?.message || "Task creation failed.");
    $("task-dialog").close();
    $("task-form").reset();
    setNotice("Draft task created", "The task was saved. It has not been dispatched to an agent.", "success");
    await openView("overview");
  } catch (error) {
    $("task-form-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

$("central-add-task").addEventListener("click", () => {
  const title = $("central-task-title").value.trim();
  const description = $("central-task-description").value;
  const dependencies = $("central-task-dependencies").value.split(",").map(value => value.trim()).filter(Boolean);
  const knownIds = new Set(centralPlanTasks.map(task => task.id));
  if (!title) {
    $("central-plan-error").textContent = "Enter a task title before adding it.";
    return;
  }
  const unknown = dependencies.filter(id => !knownIds.has(id));
  if (unknown.length) {
    $("central-plan-error").textContent = `Unknown dependency task ID: ${unknown.join(", ")}`;
    return;
  }
  const actionType = $("central-task-action").value;
  const assignedAgentId = $("central-task-agent").value || null;
  let action = null;
  if (actionType === "artifact.create_text") {
    const artifactName = $("central-task-artifact-name").value.trim();
    const artifactContent = $("central-task-artifact-content").value;
    if (!assignedAgentId) {
      $("central-plan-error").textContent = "Assign this executable task to an active agent first.";
      return;
    }
    if (!artifactName || !artifactContent.trim()) {
      $("central-plan-error").textContent = "Enter an artifact name and content for the typed action.";
      return;
    }
    action = {
      actionType: "artifact.create_text",
      payload: { name: artifactName, content: artifactContent, artifactType: "text" }
    };
  }
  const id = `task-${crypto.randomUUID()}`;
  centralPlanTasks.push({
    id,
    title,
    description,
    dependsOn: dependencies,
    priority: Number($("central-task-priority").value),
    assignedAgentId,
    ...(action ? { action } : {})
  });
  $("central-task-title").value = "";
  $("central-task-description").value = "";
  $("central-task-dependencies").value = "";
  $("central-task-action").value = "manual";
  $("central-task-artifact-name").value = "";
  $("central-task-artifact-content").value = "";
  $("central-task-title").focus();
  $("central-plan-error").textContent = "";
  renderCentralPlanTasks();
});

$("central-plan-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const submit = $("central-save-plan");
  submit.disabled = true;
  $("central-plan-error").textContent = "";
  try {
    if (!centralPlanTasks.length) throw new Error("Add at least one task before saving the plan.");
    const payload = {
      goal: $("central-plan-goal").value.trim(),
      tasks: centralPlanTasks
    };
    if (editingCentralPlan) {
      await apiRequest(`/api/central-agent/plans/${encodeURIComponent(editingCentralPlan.id)}`, "PATCH", {
        expectedRevision: editingCentralPlan.revision,
        plan: payload
      });
      setNotice("Draft plan updated", "The revised plan is saved. It remains unapproved and unexecuted.", "success");
    } else {
      await apiRequest("/api/central-agent/plans/validate", "POST", payload);
      await apiRequest("/api/central-agent/plans", "POST", payload);
      setNotice("Draft plan saved", "The plan is stored for review. It has not been approved or executed.", "success");
    }
    editingCentralPlan = null;
    centralPlanTasks = [];
    $("central-plan-form").reset();
    $("central-save-plan").textContent = "Validate and save draft";
    $("central-cancel-edit").hidden = true;
    renderCentralPlanTasks();
    await loadCentralAgent();
  } catch (error) {
    $("central-plan-error").textContent = error.message;
  } finally {
    submit.disabled = false;
  }
});

$("central-cancel-edit").addEventListener("click", () => {
  editingCentralPlan = null;
  centralPlanTasks = [];
  $("central-plan-form").reset();
  $("central-save-plan").textContent = "Validate and save draft";
  $("central-cancel-edit").hidden = true;
  $("central-plan-error").textContent = "";
  renderCentralPlanTasks();
});

$("central-refresh-plans").addEventListener("click", async () => {
  const button = $("central-refresh-plans");
  button.disabled = true;
  try { await loadCentralAgent(); }
  catch (error) { setNotice("Could not refresh plans", error.message, "error"); }
  finally { button.disabled = false; }
});

refresh().finally(() => {
  if (authError && authErrorMessages[authError]) {
    setNotice("GitHub sign-in issue", authErrorMessages[authError], "error");
  }
});
