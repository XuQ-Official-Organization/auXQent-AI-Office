const initialGitHubInstall = new URLSearchParams(window.location.search).get("github_install");
if (initialGitHubInstall) {
  showNotice(initialGitHubInstall === "connected" ? "GitHub App installed and organization connected. Run a health check and discover its repositories." : initialGitHubInstall === "cancelled" ? "GitHub App installation was cancelled." : "GitHub App installation could not be completed. Confirm the App setup URL and required Worker configuration, then retry.");
  history.replaceState({}, "", window.location.pathname + window.location.hash);
}
const readMigratedPreference = (name) => {
  const currentKey = "xuq-central-command-center-" + name;
  const legacyKey = ["xuq", "nexus", name].join("-");
  let value = localStorage.getItem(currentKey);
  if (value === null) {
    value = localStorage.getItem(legacyKey);
    if (value !== null) {
      localStorage.setItem(currentKey, value);
      localStorage.removeItem(legacyKey);
    }
  }
  return value;
};
const safeRecent = () => {
  try { const value = JSON.parse(readMigratedPreference("recent") || "[]"); return Array.isArray(value) ? value.filter((item) => typeof item === "string") : []; }
  catch { return []; }
};
const safeCollapsed = () => { try { const value=JSON.parse(localStorage.getItem("xuq-central-command-center-collapsed") || "{}"); return value && typeof value === "object" && !Array.isArray(value) ? value : {}; } catch { return {}; } };
const state = { projects: [], tasks: [], taskTemplates: [], centralAgent: null, aiOffices: [], aiOfficeData: {}, aiOfficeHandoffs: [], aiOfficeAgents: [], aiOfficeTasks: [], aiOfficeKnowledge: [], aiOfficePlans: [], conversations: [], messengerAgents: [], messengerTasks: [], messengerOffices: [], messengerPlans: [], selectedConversationId: null, activeConversation: null, automationWorkflows: [], automationRuns: {}, automationVersions: {}, aiProviders: null, mcpRegistry: null, adminData: null, agents: [], agentAssignments: [], agentEvents: [], orchestrationPlans: [], analytics: null, monitoring: null, knowledge: [], view: "all", query: "", category: "", environment: "", kind: "", status: "", recent: safeRecent(), collapsed: safeCollapsed(), integrationData: null, approvalData: null, resourceOffset: 0, pendingProviderToken: "", pendingProviderKey: "cloudflare" };
const $ = (selector) => document.querySelector(selector);
const grid = $("#project-grid");
const notice = $("#notice");
const escapeHtml = (value) => String(value ?? "").replace(/[&<>"']/g, (char) => ({ "&":"&amp;","<":"&lt;",">":"&gt;",'"':"&quot;","'":"&#39;" })[char]);
const api = async (path, options = {}) => {
  const response = await fetch(path, { ...options, headers: { "Content-Type": "application/json", ...(options.headers || {}) } });
  if (response.status === 401) throw new Error("Your private Cloudflare Access session is missing or has expired. Sign in, then reload this page.");
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw new Error(data.error || "The request could not be completed.");
  return data;
};
const showNotice = (message = "") => { notice.textContent = message; };
const remember = (id) => {
  state.recent = [id, ...state.recent.filter((item) => item !== id)].slice(0, 30);
  localStorage.setItem("xuq-central-command-center-recent", JSON.stringify(state.recent));
};
const allShortcuts = () => state.projects.flatMap((project) => project.shortcuts || []);
const updateOverview = () => {
  const shortcuts = allShortcuts();
  $("#count-projects").textContent = state.projects.length;
  $("#count-shortcuts").textContent = shortcuts.length;
  $("#count-favorites").textContent = shortcuts.filter((item) => item.favorite).length;
  $("#count-recent").textContent = state.recent.filter((id) => shortcuts.some((item) => item.id === id)).length;
  $("#nav-project-count").textContent = state.projects.length;
  const count = (predicate) => state.projects.filter(predicate).length;
  $("#count-businesses").textContent = count((item) => item.kind === "business");
  $("#count-workspaces").textContent = count((item) => !item.kind || item.kind === "project");
  $("#count-systems").textContent = count((item) => item.kind === "system");
  $("#count-active").textContent = count((item) => (item.status || "active") === "active");
  $("#count-paused").textContent = count((item) => item.status === "paused");
  $("#count-archived").textContent = count((item) => item.status === "archived");
};
const loadOperations = async () => {
  const panel = $("#operations-panel");
  try {
    const data = await api("/api/operations");
    const service = (label, status, detail) => '<div class="operation-status"><span class="operation-indicator '+(status==="operational"||status==="healthy"?"good":"attention")+'"></span><div><strong>'+escapeHtml(label)+'</strong><small>'+escapeHtml(detail)+'</small></div><span class="operation-state">'+escapeHtml(status.toUpperCase())+'</span></div>';
    panel.innerHTML = [
      service("Application", data.application.status, data.application.name),
      service("D1 database", data.database.status, "Authenticated database connectivity"),
      service("Workspace integrity", data.integrity.status, data.integrity.ownership_violations+" ownership violations · "+data.integrity.hierarchy_cycles+" hierarchy cycles"),
      '<div class="operation-metrics"><div><span>Workspaces</span><strong>'+escapeHtml(data.portfolio.workspaces)+'</strong></div><div><span>Resources</span><strong>'+escapeHtml(data.portfolio.shortcuts)+'</strong></div><div><span>Active</span><strong>'+escapeHtml(data.portfolio.active)+'</strong></div><div><span>Paused</span><strong>'+escapeHtml(data.portfolio.paused)+'</strong></div><div><span>Archived</span><strong>'+escapeHtml(data.portfolio.archived)+'</strong></div></div>'
    ].join("");
    $("#operations-checked").textContent = "Last checked: "+new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"}).format(new Date(data.checked_at));
  } catch (error) {
    panel.innerHTML = '<div class="operation-status"><span class="operation-indicator attention"></span><div><strong>Diagnostics unavailable</strong><small>'+escapeHtml(error.message)+'</small></div><span class="operation-state">UNKNOWN</span></div>';
    $("#operations-checked").textContent = "The checks could not be completed.";
  }
};
const load = async () => {
  try { const data = await api("/api/projects"); state.projects = data.projects || []; render(); }
  catch (error) { grid.innerHTML = '<div class="empty">Your private workspace could not be loaded. Confirm Cloudflare Access is active, then reload.</div>'; showNotice(error.message); }
};
const renderIntegrationRows = (container, rows, emptyMessage, renderRow) => {
  container.innerHTML = rows.length ? rows.map(renderRow).join("") : '<div class="integration-empty">'+escapeHtml(emptyMessage)+'</div>';
};
const loadIntegrations = async (append = false) => {
  const notice = $("#integrations-notice");
  try {
    const offset = append ? state.resourceOffset : 0;
    const [providers, connections, resources, sync, audit] = await Promise.all([
      api("/api/providers"),
      api("/api/provider-connections"),
      api("/api/resources?limit=50&offset="+offset),
      api("/api/provider-sync-state"),
      api("/api/audit-events")
    ]);
    state.integrationData = { providers: providers.providers || [], connections: connections.connections || [], resources: resources.resources || [], total: resources.total || 0, nextOffset: resources.next_offset, sync: sync.sync || [], events: audit.events || [] };
    if (append && state._resourceRows) state.integrationData.resources = [...state._resourceRows, ...state.integrationData.resources];
    state._resourceRows = state.integrationData.resources;
    state.resourceOffset = state.integrationData.resources.length;
    $("#integration-summary").innerHTML = [
      ["PROVIDERS",state.integrationData.providers.length],
      ["CONNECTED ACCOUNTS",state.integrationData.connections.filter((item)=>item.status==="connected").length],
      ["INVENTORY RESOURCES",state.integrationData.total],
      ["SYNC JOBS",state.integrationData.sync.length]
    ].map(([label,value])=>'<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    renderIntegrationRows($("#provider-catalog"),state.integrationData.providers,"No providers are registered.",(provider)=>{
      const count=state.integrationData.connections.filter((item)=>item.provider_key===provider.key).length;
      const isCloudflare=provider.key==="cloudflare";
      const isGitHub=provider.key==="github";
      const isSupabase=provider.key==="supabase";
      const isVercel=provider.key==="vercel";
      const status=provider.implementationStatus==="read_only"?"READ ONLY":provider.implementationStatus==="adapter_contract"?"ADAPTER READY · LIVE VERIFICATION PENDING":"CATALOG ONLY";
      return '<article class="provider-card"><div class="provider-card-top"><span class="provider-mark">'+escapeHtml(provider.name.slice(0,1))+'</span><span class="integration-state state-catalog">'+status+'</span></div><h4>'+escapeHtml(provider.name)+'</h4><p>'+escapeHtml(provider.description)+'</p><div class="provider-card-meta"><span>'+escapeHtml(provider.resourceTypes.length)+' resource types</span><span>'+escapeHtml(count)+' accounts</span></div>'+(isCloudflare?'<button class="secondary-button provider-connect-button" type="button" data-connect-provider="cloudflare">Connect Cloudflare</button>':isSupabase?'<button class="secondary-button provider-connect-button" type="button" data-connect-provider="supabase">Connect Supabase</button>' :isGitHub?'<button class="secondary-button provider-connect-button" type="button" data-connect-provider="github">Connect GitHub App</button>':isVercel?'<button class="secondary-button provider-connect-button" type="button" data-connect-provider="vercel">Connect Vercel</button>':'')+'</article>';
    });
    renderIntegrationRows($("#provider-connections"),state.integrationData.connections,"No provider accounts are connected yet. Connect a supported provider to begin read-only resource discovery.",(item)=>
      '<article class="integration-row"><div><strong>'+escapeHtml(item.display_name)+'</strong><small>'+escapeHtml(item.provider_key)+' · '+escapeHtml(item.external_account_id)+'</small>'+(item.provider_key==="cloudflare"||item.provider_key==="github"||item.provider_key==="supabase"||item.provider_key==="vercel"?'<div class="provider-discovery-actions">'+(item.status!=="disconnected"?'<button class="mini-button" type="button" data-check-connection="'+escapeHtml(item.id)+'">Check connection</button>':'')+(item.status==="connected"?(item.provider_key==="cloudflare"?'<button class="mini-button" type="button" data-discover="worker" data-connection="'+escapeHtml(item.id)+'">Discover Workers</button><button class="mini-button" type="button" data-discover="d1_database" data-connection="'+escapeHtml(item.id)+'">Discover D1</button>':item.provider_key==="github"?'<button class="mini-button" type="button" data-discover="organization" data-connection="'+escapeHtml(item.id)+'">Discover Organization</button><button class="mini-button" type="button" data-discover="repository" data-connection="'+escapeHtml(item.id)+'">Discover Repositories</button>':item.provider_key==="vercel"?(item.external_account_id.startsWith("user:")?'<button class="mini-button" type="button" data-discover="user" data-connection="'+escapeHtml(item.id)+'">Discover Personal Account</button>':'<button class="mini-button" type="button" data-discover="team" data-connection="'+escapeHtml(item.id)+'">Discover Team</button>')+'<button class="mini-button" type="button" data-discover="project" data-connection="'+escapeHtml(item.id)+'">Discover Projects</button>':'<button class="mini-button" type="button" data-discover="organization" data-connection="'+escapeHtml(item.id)+'">Discover Organization</button><button class="mini-button" type="button" data-discover="project" data-connection="'+escapeHtml(item.id)+'">Discover Projects</button>')+'<button class="mini-button" type="button" data-disconnect-connection="'+escapeHtml(item.id)+'">Disconnect</button>':'')+'</div>':'')+'</div><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.replaceAll("_"," ").toUpperCase())+'</span></article>'
    );
    $("#resource-total").textContent=state.integrationData.total+" resources";
    const resourceRows=state.integrationData.resources.map((item)=>{
      const link = typeof item.canonical_url==="string" && /^https:\/\//i.test(item.canonical_url) ? '<a href="'+escapeHtml(item.canonical_url)+'" target="_blank" rel="noopener noreferrer">Open provider resource ↗</a>' : "";
      return '<tr><td><strong>'+escapeHtml(item.display_name)+'</strong><small>'+escapeHtml(item.workspace_name || "Unassigned")+'</small></td><td>'+escapeHtml(item.provider_key)+'<small>'+escapeHtml(item.resource_type)+'</small></td><td><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.toUpperCase())+'</span></td><td>'+escapeHtml(item.environment)+'</td><td>'+escapeHtml(item.last_synced_at || "Not synced")+'</td><td>'+link+'</td></tr>';
    }).join("");
    $("#resource-inventory").innerHTML=resourceRows ? '<table class="integration-table"><thead><tr><th>RESOURCE</th><th>PROVIDER</th><th>STATUS</th><th>ENVIRONMENT</th><th>LAST SYNC</th><th>LINK</th></tr></thead><tbody>'+resourceRows+'</tbody></table>' : '<div class="integration-empty">No discovered resources yet. Provider discovery will populate this inventory after secure account authorization is implemented.</div>';
    $("#load-more-resources").hidden=state.integrationData.nextOffset===null;
    $("#load-more-resources").disabled=state.integrationData.nextOffset===null;
    renderIntegrationRows($("#provider-sync"),state.integrationData.sync,"No synchronization runs recorded yet.",(item)=>
      '<article class="integration-row"><div><strong>'+escapeHtml(item.connection_name)+' · '+escapeHtml(item.resource_type)+'</strong><small>Last success: '+escapeHtml(item.last_success_at || "Never")+'</small></div><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.toUpperCase())+'</span></article>'
    );
    renderIntegrationRows($("#integration-audit"),state.integrationData.events,"No audit events recorded yet.",(item)=>
      '<article class="integration-row"><div><strong>'+escapeHtml(item.action)+'</strong><small>'+escapeHtml(item.target_type)+' · '+escapeHtml(item.provider_key || "Internal")+' · '+escapeHtml(item.created_at)+'</small></div><span class="integration-state state-'+escapeHtml(item.result)+'">'+escapeHtml(item.result.toUpperCase())+'</span></article>'
    );
    filterIntegrations();
    $("#integrations-checked").textContent="Last checked: "+new Intl.DateTimeFormat(undefined,{dateStyle:"medium",timeStyle:"short"}).format(new Date());
    notice.textContent="";
  } catch(error) {
    notice.textContent=error.message+" If the provider inventory migration has not been approved and applied, these tables are not available yet.";
  }
};
const loadApprovals = async () => {
  const notice=$("#approvals-notice");
  try {
    const [approvals,events]=await Promise.all([api("/api/approvals"),api("/api/approval-events")]);
    state.approvalData={approvals:approvals.approvals||[],events:events.events||[]};
    const counts=["pending","approved","consumed"];
    $("#approval-summary").innerHTML=[
      ["PENDING",state.approvalData.approvals.filter((item)=>item.status==="pending").length],
      ["APPROVED",state.approvalData.approvals.filter((item)=>item.status==="approved").length],
      ["CONSUMED",state.approvalData.approvals.filter((item)=>item.status==="consumed").length],
      ["RECENT EVENTS",state.approvalData.events.length]
    ].map(([label,value])=>'<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#approval-list").innerHTML=state.approvalData.approvals.length?state.approvalData.approvals.map((item)=>{
      const target=escapeHtml(item.target_type)+": "+escapeHtml(item.target_id);
      const detail=escapeHtml(item.risk_level)+" · "+escapeHtml(item.environment)+" · "+escapeHtml(item.requested_at);
      const actions=item.status==="pending"?'<div class="provider-discovery-actions"><button class="mini-button" type="button" data-approval-decision="approved" data-approval-id="'+escapeHtml(item.id)+'">Approve</button><button class="mini-button" type="button" data-approval-decision="rejected" data-approval-id="'+escapeHtml(item.id)+'">Reject</button></div>':"";
      return '<article class="integration-row approval-row"><div><strong>'+escapeHtml(item.action)+'</strong><small>'+target+' · '+detail+'</small>'+(item.justification?'<p>'+escapeHtml(item.justification)+'</p>':'')+actions+'</div><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.toUpperCase())+'</span></article>';
    }).join(""):'<div class="integration-empty">No action approval requests have been created.</div>';
    $("#approval-events").innerHTML=state.approvalData.events.length?state.approvalData.events.map((item)=>{
      const detail=item.details||{};
      return '<article class="integration-row"><div><strong>'+escapeHtml(item.event_type.toUpperCase())+' · '+escapeHtml(detail.action||"Approval event")+'</strong><small>'+escapeHtml(detail.target_type||"")+' '+escapeHtml(detail.target_id||"")+' · '+escapeHtml(item.created_at)+'</small></div><span class="integration-state state-'+escapeHtml(item.event_type)+'">'+escapeHtml(item.event_type.toUpperCase())+'</span></article>';
    }).join(""):'<div class="integration-empty">No approval events recorded yet.</div>';
    filterApprovals();
    notice.textContent="";
  } catch(error) { notice.textContent=error.message+" If migration 0006 has not been approved and applied, the Approval Center database is not available yet."; }
};
const filterApprovals = () => {
  const query=state.query.trim().toLowerCase();
  for (const selector of ["#approval-list","#approval-events"]) {
    const container=$(selector);
    for (const item of container.children) item.hidden=Boolean(query)&&!item.textContent.toLowerCase().includes(query);
  }
};
const filterIntegrations = () => {
  const query = state.query.trim().toLowerCase();
  const selectors = ["#provider-catalog", "#provider-connections", "#provider-sync", "#integration-audit"];
  for (const selector of selectors) {
    const container = $(selector);
    for (const item of container.children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
  }
  const tableRows = $("#resource-inventory").querySelectorAll("tbody tr");
  for (const row of tableRows) row.hidden = Boolean(query) && !row.textContent.toLowerCase().includes(query);
};
const TASK_STATUS_LABELS = { inbox: "Inbox", ready: "Ready", in_progress: "In progress", blocked: "Blocked", completed: "Completed", cancelled: "Cancelled" };
const TASK_NEXT_STATUSES = {
  inbox: ["inbox", "ready", "in_progress", "cancelled"],
  ready: ["ready", "inbox", "in_progress", "blocked", "cancelled"],
  in_progress: ["in_progress", "ready", "blocked", "completed", "cancelled"],
  blocked: ["blocked", "ready", "in_progress", "cancelled"],
  completed: ["completed", "ready"],
  cancelled: ["cancelled", "inbox"]
};
const renderTasks = () => {
  const query = state.query.trim().toLowerCase();
  const status = $("#task-status-filter").value;
  const priority = $("#task-priority-filter").value;
  const dueFilter = $("#task-due-filter").value;
  const assignmentFilter = $("#task-assignment-filter").value;
  const workspaceFilter = $("#task-workspace-filter").value;
  const now = Date.now();
  const rows = state.tasks.filter((task) => {
    const assignment = state.agentAssignments.find((item) => item.task_id === task.id && ["proposed","accepted"].includes(item.status));
    const assigned = Boolean(assignment);
    const dueTime = task.due_at ? Date.parse(task.due_at) : null;
    const overdue = dueTime !== null && Number.isFinite(dueTime) && dueTime < now && !["completed","cancelled"].includes(task.status);
    const dueMatches = !dueFilter || (dueFilter === "none" && dueTime === null) ||
      (dueFilter === "overdue" && overdue) || (dueFilter === "upcoming" && dueTime !== null && Number.isFinite(dueTime) && dueTime >= now);
    return (!status || task.status === status) &&
      (!priority || task.priority === priority) &&
      dueMatches &&
      (!assignmentFilter || (assignmentFilter === "assigned" ? assigned : !assigned)) &&
      (!workspaceFilter || task.workspace_id === workspaceFilter) &&
      (!query || [task.title, task.description, task.priority, task.status, task.workspace_name].join(" ").toLowerCase().includes(query));
  });
  $("#task-count").textContent = rows.length + (rows.length === 1 ? " task" : " tasks");
  $("#task-list").innerHTML = rows.length ? rows.map((task) => {
    const workspace = state.projects.find((item) => item.id === task.workspace_id);
    const options = (TASK_NEXT_STATUSES[task.status] || [task.status]).map((value) =>
      '<option value="'+value+'" '+(value===task.status?"selected":"")+'>'+escapeHtml(TASK_STATUS_LABELS[value] || value)+'</option>'
    ).join("");
    const due = task.due_at ? new Date(task.due_at).toLocaleDateString() : "No due date";
    const openAssignment = state.agentAssignments.find((item) => item.task_id === task.id && ["proposed","accepted"].includes(item.status));
    const assignedAgent = openAssignment ? state.agents.find((item) => item.id === openAssignment.agent_id) : null;
    const assignmentLabel = openAssignment ? (assignedAgent?.display_name || openAssignment.agent_name || "Agent") + " · " + openAssignment.status : "Unassigned";
    return '<article class="task-card" data-task-id="'+escapeHtml(task.id)+'"><div class="task-card-main"><div class="task-card-top"><span class="task-priority priority-'+escapeHtml(task.priority)+'">'+escapeHtml(task.priority.toUpperCase())+'</span><span class="task-created">'+escapeHtml(new Date(task.created_at).toLocaleDateString())+'</span></div><h3>'+escapeHtml(task.title)+'</h3>'+(task.description?'<p>'+escapeHtml(task.description)+'</p>':'')+'<div class="task-meta"><span>'+escapeHtml(workspace?.name || "Unassigned workspace")+'</span><span>'+escapeHtml(due)+'</span><span>Assigned: '+escapeHtml(assignmentLabel)+'</span></div></div><div class="task-card-actions"><label><span>STATUS</span><select data-task-status="'+escapeHtml(task.id)+'">'+options+'</select></label><button class="mini-button" type="button" data-task-assignment="'+escapeHtml(task.id)+'">Assignment</button><button class="mini-button" type="button" data-task-runs="'+escapeHtml(task.id)+'">Runs</button><button class="mini-button" type="button" data-task-events="'+escapeHtml(task.id)+'">Activity</button><button class="mini-button" type="button" data-task-dependencies="'+escapeHtml(task.id)+'">Dependencies</button><button class="mini-button" type="button" data-task-comments="'+escapeHtml(task.id)+'">Comments</button><button class="mini-button" type="button" data-save-task-template="'+escapeHtml(task.id)+'">Save template</button></div><div class="task-event-panel" data-task-event-panel="'+escapeHtml(task.id)+'" hidden></div></article>';
  }).join("") : '<div class="integration-empty">No tasks match this view. Create a task to start the central work register.</div>';
};
const renderTaskTemplates = () => {
  const target = $("#task-template-list");
  if (!target) return;
  target.innerHTML = state.taskTemplates.length ? state.taskTemplates.map((item) =>
    '<article class="task-template-card"><div><strong>'+escapeHtml(item.title)+'</strong><p>'+escapeHtml(item.description || "No description")+'</p><small>'+escapeHtml(item.priority)+' priority · '+(item.due_offset_days === null ? "No due-date offset" : escapeHtml(String(item.due_offset_days))+" days after creation")+'</small></div><div class="task-template-actions"><button class="mini-button" type="button" data-use-task-template="'+escapeHtml(item.id)+'">Create task</button><button class="mini-button" type="button" data-delete-task-template="'+escapeHtml(item.id)+'">Delete</button></div></article>'
  ).join("") : '<div class="integration-empty">No saved templates yet. Save a task as a template to reuse its title, description, and priority.</div>';
};
const loadTasks = async () => {
  const notice = $("#tasks-notice");
  try {
    const [result, agents, assignments, templates] = await Promise.all([
      api("/api/tasks?limit=100"), api("/api/agents"), api("/api/agent-assignments"), api("/api/task-templates")
    ]);
    state.tasks = result.tasks || [];
    const workspaceFilter = $("#task-workspace-filter");
    const selectedWorkspace = workspaceFilter.value;
    workspaceFilter.innerHTML = '<option value="">All workspaces</option>' + state.projects.map((project) =>
      '<option value="'+escapeHtml(project.id)+'">'+escapeHtml(project.name)+'</option>'
    ).join("");
    workspaceFilter.value = selectedWorkspace;
    state.taskTemplates = templates.templates || [];
    renderTaskTemplates();
    state.agents = agents.agents || [];
    state.agentAssignments = assignments.assignments || [];
    renderTasks();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " If migration 0008 has not been approved and applied, the Task Engine database is not available yet.";
    $("#task-list").innerHTML = '<div class="integration-empty">Task Engine is not available until its database migration is applied.</div>';
  }
};
const AGENT_NEXT_STATUSES = {
  draft: ["draft", "available", "paused", "archived"],
  available: ["available", "paused", "archived"],
  paused: ["paused", "available", "archived"],
  archived: ["archived"]
};
const ASSIGNMENT_NEXT_STATUSES = {
  proposed: ["proposed", "accepted", "declined", "cancelled"],
  accepted: ["accepted", "completed", "cancelled"],
  declined: ["declined"],
  cancelled: ["cancelled"],
  completed: ["completed"]
};
const loadWorkforce = async () => {
  const notice = $("#workforce-notice");
  try {
    const [agents, assignments, events, tasks] = await Promise.all([
      api("/api/agents"), api("/api/agent-assignments"), api("/api/agent-events"), api("/api/tasks?limit=100")
    ]);
    state.agents = agents.agents || [];
    state.agentAssignments = assignments.assignments || [];
    state.agentEvents = events.events || [];
    state.tasks = tasks.tasks || [];
    const openAssignments = state.agentAssignments.filter((item) => item.status === "proposed" || item.status === "accepted").length;
    $("#workforce-summary").innerHTML = [
      ["AGENTS", state.agents.length],
      ["AVAILABLE", state.agents.filter((item) => item.status === "available").length],
      ["OPEN ASSIGNMENTS", openAssignments],
      ["RECENT EVENTS", state.agentEvents.length]
    ].map(([label, value]) => '<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#agent-directory").innerHTML = state.agents.length ? state.agents.map((agent) => {
      let capabilities = [];
      try { capabilities = JSON.parse(agent.capabilities_json || "[]"); } catch { capabilities = []; }
      const options = (AGENT_NEXT_STATUSES[agent.status] || [agent.status]).map((value) =>
        '<option value="'+value+'" '+(value===agent.status?"selected":"")+'>'+escapeHtml(value.toUpperCase())+'</option>'
      ).join("");
      const assignmentCount = state.agentAssignments.filter((item) => item.agent_id === agent.id && ["proposed","accepted"].includes(item.status)).length;
      return '<article class="agent-card"><div class="agent-card-top"><span class="agent-type">'+escapeHtml(agent.agent_type.toUpperCase())+'</span><span class="integration-state state-'+escapeHtml(agent.status)+'">'+escapeHtml(agent.status.toUpperCase())+'</span></div><h3>'+escapeHtml(agent.display_name)+'</h3><strong class="agent-role">'+escapeHtml(agent.role)+'</strong>'+(agent.description?'<p>'+escapeHtml(agent.description)+'</p>':'')+'<div class="agent-capabilities">'+capabilities.map((value)=>'<span>'+escapeHtml(value)+'</span>').join("")+'</div><div class="agent-meta"><span>Mode: '+escapeHtml(agent.operating_mode.replaceAll("_"," "))+'</span><span>Open assignments: '+assignmentCount+'</span></div>'+(agent.provider_key||agent.model_key?'<div class="agent-meta"><span>Provider: '+escapeHtml(agent.provider_key||"Not set")+'</span><span>Model: '+escapeHtml(agent.model_key||"Not set")+'</span></div>':'')+'<div class="agent-card-actions"><label><span>PROFILE STATUS</span><select data-agent-status="'+escapeHtml(agent.id)+'">'+options+'</select></label></div></article>';
    }).join("") : '<div class="integration-empty">No agent profiles registered. Create a profile to define a role and its boundaries.</div>';
    $("#agent-assignments").innerHTML = state.agentAssignments.length ? state.agentAssignments.map((item) => {
      const task = state.tasks.find((candidate) => candidate.id === item.task_id);
      const options = (ASSIGNMENT_NEXT_STATUSES[item.status] || [item.status]).map((value) =>
        '<option value="'+value+'" '+(value===item.status?"selected":"")+'>'+escapeHtml(value.toUpperCase())+'</option>'
      ).join("");
      return '<article class="integration-row"><div><strong>'+escapeHtml(item.agent_name)+'</strong><small>'+escapeHtml(task?.title || item.task_id)+' · '+escapeHtml(item.notes || "No assignment notes")+'</small></div><label class="assignment-status-label"><span>ASSIGNMENT</span><select data-assignment-status="'+escapeHtml(item.id)+'">'+options+'</select></label></article>';
    }).join("") : '<div class="integration-empty">No task assignments have been proposed.</div>';
    $("#agent-events").innerHTML = state.agentEvents.length ? state.agentEvents.map((item) => {
      const details = item.details || {};
      return '<article class="integration-row"><div><strong>'+escapeHtml(item.event_type)+'</strong><small>'+escapeHtml(item.agent_id)+' · '+escapeHtml(item.created_at)+'</small></div><span class="integration-state state-catalog">'+escapeHtml(item.task_id ? "TASK LINKED" : "PROFILE")+'</span></article>';
    }).join("") : '<div class="integration-empty">No workforce activity has been recorded.</div>';
    filterWorkforce();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " If migrations 0008–0009 have not been approved and applied, Task Engine or Workforce data is not available yet.";
  }
};
const filterWorkforce = () => {
  const query = state.query.trim().toLowerCase();
  for (const selector of ["#agent-directory", "#agent-assignments", "#agent-events"]) {
    const container = $(selector);
    for (const item of container.children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
  }
};
const renderKnowledge = () => {
  const query = state.query.trim().toLowerCase();
  const rows = state.knowledge.filter((item) =>
    !query || [item.title, item.description, item.source_type, item.status, item.tags_json].join(" ").toLowerCase().includes(query)
  );
  $("#knowledge-count").textContent = rows.length + (rows.length === 1 ? " document" : " documents");
  $("#knowledge-list").innerHTML = rows.length ? rows.map((item) => {
    let tags = [];
    try { tags = JSON.parse(item.tags_json || "[]"); } catch { tags = []; }
    const statusOptions = (item.status === "draft" ? ["draft","published","archived"] : item.status === "published" ? ["published","draft","archived"] : ["archived","draft"])
      .map((value) => '<option value="'+value+'" '+(value===item.status?"selected":"")+'>'+escapeHtml(value.toUpperCase())+'</option>').join("");
    const link = item.source_url ? '<a class="knowledge-source-link" href="'+escapeHtml(item.source_url)+'" target="_blank" rel="noopener noreferrer">Open HTTPS reference ↗</a>' : "";
    return '<article class="knowledge-card" data-knowledge-id="'+escapeHtml(item.id)+'"><div class="knowledge-card-top"><span class="knowledge-type">'+escapeHtml(item.source_type.toUpperCase())+'</span><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.toUpperCase())+'</span></div><h3>'+escapeHtml(item.title)+'</h3>'+(item.description?'<p>'+escapeHtml(item.description)+'</p>':'')+'<div class="knowledge-tags">'+tags.map((tag)=>'<span>'+escapeHtml(tag)+'</span>').join("")+'</div><div class="knowledge-card-footer"><span>Version '+escapeHtml(item.current_version)+' · Updated '+escapeHtml(item.updated_at)+'</span>'+link+'</div><div class="knowledge-card-actions"><button class="mini-button" type="button" data-knowledge-edit="'+escapeHtml(item.id)+'">Open / edit</button><button class="mini-button" type="button" data-knowledge-versions="'+escapeHtml(item.id)+'">Version history</button><label><span>STATUS</span><select data-knowledge-status="'+escapeHtml(item.id)+'">'+statusOptions+'</select></label></div><div class="knowledge-version-panel" data-knowledge-panel="'+escapeHtml(item.id)+'" hidden></div></article>';
  }).join("") : '<div class="integration-empty">No Knowledge documents match this view. Create a note or save an HTTPS reference.</div>';
};
const loadKnowledge = async () => {
  const notice = $("#knowledge-notice");
  try {
    const status = $("#knowledge-status-filter").value;
    const query = encodeURIComponent(state.query.trim());
    const result = await api("/api/knowledge?limit=100&q="+query+(status?"&status="+encodeURIComponent(status):""));
    state.knowledge = result.documents || [];
    renderKnowledge();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " If migration 0010 has not been approved and applied, the Knowledge library is not available yet.";
    $("#knowledge-list").innerHTML = '<div class="integration-empty">Knowledge library is not available until its database migration is applied.</div>';
  }
};
const openKnowledgeEditor = async (documentId = null) => {
  const form = $("#knowledge-form");
  form.reset();
  form.dataset.mode = documentId ? "edit" : "create";
  delete form.dataset.id;
  $("#knowledge-dialog-title").textContent = documentId ? "Edit document" : "New document";
  if (documentId) {
    try {
      const result = await api("/api/knowledge/" + encodeURIComponent(documentId));
      const doc = result.document;
      form.elements.title.value = doc.title;
      form.elements.description.value = doc.description;
      form.elements.content.value = doc.content;
      form.elements.source_type.value = doc.source_type;
      form.elements.source_url.value = doc.source_url || "";
      let tags = [];
      try { tags = JSON.parse(doc.tags_json || "[]"); } catch { tags = []; }
      form.elements.tags.value = tags.join(", ");
      form.dataset.id = doc.id;
    } catch (error) { $("#knowledge-notice").textContent = error.message; return; }
  }
  knowledgeDialog.showModal();
};
const renderMonitoringIncidents = (incidents) => {
  $("#monitoring-incidents").innerHTML = incidents.length ? incidents.map((incident) => {
    const actions = incident.status === "open"
      ? '<button class="secondary-button" type="button" data-incident-status="acknowledged" data-incident-id="'+escapeHtml(incident.id)+'">Acknowledge</button><button class="secondary-button" type="button" data-incident-status="resolved" data-incident-id="'+escapeHtml(incident.id)+'">Resolve</button>'
      : incident.status === "acknowledged"
        ? '<button class="secondary-button" type="button" data-incident-status="resolved" data-incident-id="'+escapeHtml(incident.id)+'">Resolve</button>'
        : "";
    return '<article class="monitoring-incident"><div class="monitoring-incident-top"><span class="monitoring-severity severity-'+escapeHtml(incident.severity)+'">'+escapeHtml(incident.severity.toUpperCase())+'</span><span class="integration-state state-'+escapeHtml(incident.status)+'">'+escapeHtml(incident.status.toUpperCase())+'</span></div><h4>'+escapeHtml(incident.issue_code.replaceAll("_"," "))+'</h4><p>'+escapeHtml(incident.summary)+'</p><small>First seen '+escapeHtml(new Date(incident.first_seen_at+"Z").toLocaleString())+' · Last seen '+escapeHtml(new Date(incident.last_seen_at+"Z").toLocaleString())+' · Count '+escapeHtml(incident.occurrence_count)+'</small><div class="monitoring-incident-actions">'+actions+'<button class="secondary-button" type="button" data-incident-events="'+escapeHtml(incident.id)+'">Event history</button></div><div id="incident-events-'+escapeHtml(incident.id)+'" class="monitoring-incident-events" hidden></div></article>';
  }).join("") : '<div class="integration-empty">No incidents recorded yet. Use “Evaluate & record incidents” to persist the current health signals.</div>';
};
const loadMonitoring = async () => {
  const notice = $("#monitoring-notice");
  try {
    const [result, incidentResult] = await Promise.all([
      api("/api/monitoring/overview"),
      api("/api/monitoring/incidents")
    ]);
    state.monitoring = result.monitoring;
    renderMonitoringIncidents(incidentResult.incidents || []);
    const data = state.monitoring;
    const labels = { healthy: "All monitored checks are clear", attention: "Some operational checks need attention", degraded: "One or more provider sync checks are failing" };
    $("#monitoring-status").className = "monitoring-status state-"+escapeHtml(data.status);
    $("#monitoring-status").innerHTML = '<strong>'+escapeHtml(data.status.toUpperCase())+'</strong><span>'+escapeHtml(labels[data.status] || "Monitoring status")+'</span>';
    const checks = data.checks;
    $("#monitoring-checks").innerHTML = [
      ["PROVIDER ISSUES",checks.providerConnectionsNeedingAttention],
      ["FAILED SYNCS",checks.failedProviderSyncs],
      ["FAILED RUNS · 24H",checks.failedTaskRuns24h],
      ["OVERDUE TASKS",checks.overdueTasks]
    ].map(([label,value])=>'<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#monitoring-issues").innerHTML = data.issues.length ? data.issues.map((issue)=>
      '<article class="monitoring-issue"><div><span class="monitoring-severity severity-'+escapeHtml(issue.severity)+'">'+escapeHtml(issue.severity.toUpperCase())+'</span><strong>'+escapeHtml(issue.code.replaceAll("_"," "))+'</strong><p>'+escapeHtml(issue.summary)+'</p></div><strong class="monitoring-count">'+escapeHtml(issue.count)+'</strong></article>'
    ).join("") : '<div class="integration-empty">No active health signals. All monitored checks are clear.</div>';
    $("#monitoring-generated").textContent = "Checked " + new Date(data.generatedAt).toLocaleString();
    filterMonitoring();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Provider and operational migrations must be available before monitoring can report all checks.";
  }
};
const filterMonitoring = () => {
  const query = state.query.trim().toLowerCase();
  for (const item of $("#monitoring-issues").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
};
const analyticsGroups = [
  ["Tasks by status", "tasksByStatus", "status"],
  ["Tasks by priority", "tasksByPriority", "priority"],
  ["Agents by status", "agentsByStatus", "status"],
  ["Knowledge documents", "knowledgeByStatus", "status"],
  ["Orchestration plans", "plansByStatus", "status"],
  ["Task runs", "runsByStatus", "status"],
  ["Provider connections", "connectionsByProvider", "provider_key"],
  ["Discovered resources", "resourcesByProvider", "provider_key"]
];
const renderAnalyticsSnapshots = (snapshots) => {
  const items = snapshots || [];
  $("#analytics-history").innerHTML = items.length ? items.map((item,index) => {
    const totals = item.metrics.totals;
    const previous = items[index+1]?.metrics?.totals;
    const metrics = [["TASKS",totals.tasks],["OPEN",totals.openTasks],["OVERDUE",totals.overdueTasks],["ACTIVITY · 7D",totals.activityEvents7d]];
    return '<article class="analytics-snapshot"><div class="analytics-snapshot-head"><strong>'+escapeHtml(new Date(item.captured_at+"Z").toLocaleString())+'</strong><span>IMMUTABLE SNAPSHOT</span></div><div class="analytics-snapshot-metrics">'+metrics.map(([label,value]) => {
      const delta = previous ? Number(value)-Number(previous[label==="TASKS"?"tasks":label==="OPEN"?"openTasks":label==="OVERDUE"?"overdueTasks":"activityEvents7d"]) : null;
      return '<div><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong>'+(delta===null?'':'<small>'+escapeHtml(delta>0?"+": "")+escapeHtml(delta)+' vs previous</small>')+'</div>';
    }).join("")+'</div></article>';
  }).join("") : '<div class="integration-empty">No historical snapshots yet. Capture the first snapshot to start tracking trends.</div>';
};
const loadAnalytics = async () => {
  const notice = $("#analytics-notice");
  try {
    const [result, history] = await Promise.all([
      api("/api/analytics/overview"),
      api("/api/analytics/snapshots")
    ]);
    state.analytics = result.analytics;
    renderAnalyticsSnapshots(history.snapshots || []);
    const totals = state.analytics.totals;
    $("#analytics-summary").innerHTML = [
      ["TASKS", totals.tasks], ["OPEN TASKS", totals.openTasks],
      ["OVERDUE", totals.overdueTasks], ["ACTIVITY · 7 DAYS", totals.activityEvents7d]
    ].map(([label,value]) => '<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    const extra = [
      ["AGENTS", totals.agents], ["KNOWLEDGE DOCUMENTS", totals.knowledgeDocuments],
      ["ORCHESTRATION PLANS", totals.orchestrationPlans], ["TASK RUNS", totals.taskRuns],
      ["PROVIDER CONNECTIONS", totals.providerConnections], ["DISCOVERED RESOURCES", totals.discoveredResources]
    ];
    $("#analytics-breakdowns").innerHTML = '<section class="analytics-group analytics-totals"><h3>Workspace totals</h3><div class="analytics-total-grid">'+extra.map(([label,value])=>'<div><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("")+'</div></section>' +
      analyticsGroups.map(([title,key,label]) => {
        const rows = state.analytics[key] || [];
        const max = Math.max(1, ...rows.map((row)=>Number(row.count||0)));
        return '<section class="analytics-group"><h3>'+escapeHtml(title)+'</h3>'+(rows.length?rows.map((row)=>{
          const value=Number(row.count||0);
          const name=label==="provider_key" ? row.provider_key+(row.status?" · "+row.status:row.resource_type?" · "+row.resource_type:"") : row[label];
          return '<div class="analytics-row"><div><span>'+escapeHtml(String(name||"Unknown").replaceAll("_"," "))+'</span><strong>'+escapeHtml(value)+'</strong></div><div class="analytics-meter"><span style="width:'+Math.max(0,Math.min(100,value/max*100))+'%"></span></div></div>';
        }).join(""):'<div class="integration-empty">No records yet.</div>')+'</section>';
      }).join("");
    $("#analytics-generated").textContent = "Updated " + new Date(state.analytics.generatedAt).toLocaleString();
    filterAnalytics();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Required domain migrations must be applied before Analytics can aggregate every module.";
  }
};
const filterAnalytics = () => {
  const query = state.query.trim().toLowerCase();
  for (const item of $("#analytics-breakdowns").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
};
const ORCHESTRATION_NEXT_STATUSES = {
  draft: ["draft", "ready", "cancelled"],
  ready: ["ready", "completed", "cancelled"],
  completed: ["completed"],
  cancelled: ["cancelled"]
};
const loadOrchestrator = async () => {
  const notice = $("#orchestrator-notice");
  try {
    const [plans, tasks] = await Promise.all([api("/api/orchestration-plans"), api("/api/tasks?limit=100")]);
    state.orchestrationPlans = plans.plans || [];
    state.tasks = tasks.tasks || [];
    const summary = [
      ["PLANS", state.orchestrationPlans.length],
      ["DRAFT", state.orchestrationPlans.filter((item) => item.status === "draft").length],
      ["READY", state.orchestrationPlans.filter((item) => item.status === "ready").length],
      ["COMPLETED", state.orchestrationPlans.filter((item) => item.status === "completed").length]
    ];
    $("#orchestration-summary").innerHTML = summary.map(([label,value]) =>
      '<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>'
    ).join("");
    $("#orchestration-plans").innerHTML = state.orchestrationPlans.length ? state.orchestrationPlans.map((plan) => {
      const options = (ORCHESTRATION_NEXT_STATUSES[plan.status] || [plan.status]).map((value) =>
        '<option value="'+value+'" '+(value===plan.status?"selected":"")+'>'+escapeHtml(value.toUpperCase())+'</option>'
      ).join("");
      const steps = (plan.steps || []).map((step) =>
        '<li><span class="orchestration-position">'+(Number(step.position)+1)+'</span><div><strong>'+escapeHtml(step.task_title)+'</strong><small>'+escapeHtml(step.task_status.replaceAll("_"," "))+'</small></div></li>'
      ).join("");
      return '<article class="orchestration-card"><div class="agent-card-top"><span class="agent-type">'+(plan.step_count || 0)+' TASKS</span><span class="integration-state state-'+escapeHtml(plan.status)+'">'+escapeHtml(plan.status.toUpperCase())+'</span></div><h3>'+escapeHtml(plan.title)+'</h3>'+(plan.description?'<p>'+escapeHtml(plan.description)+'</p>':'')+'<ol class="orchestration-steps">'+steps+'</ol><div class="orchestration-actions"><label><span>PLAN STATUS</span><select data-orchestration-status="'+escapeHtml(plan.id)+'">'+options+'</select></label></div></article>';
    }).join("") : '<div class="integration-empty">No orchestration plans yet. Create a plan from existing Task Engine records.</div>';
    filterOrchestrator();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm that the approved orchestration schema migration is applied before using this view.";
  }
};
const filterOrchestrator = () => {
  const query = state.query.trim().toLowerCase();
  for (const item of $("#orchestration-plans").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
};
const renderOrchestrationTaskPicker = () => {
  const selected = new Set(state.orchestrationTaskOrder);
  $("#orchestration-task-picker").innerHTML = state.tasks.filter((task) => task.status !== "cancelled").map((task) =>
    '<label class="orchestration-task-choice"><input type="checkbox" data-orchestration-task="'+escapeHtml(task.id)+'" '+(selected.has(task.id)?"checked":"")+'><span><strong>'+escapeHtml(task.title)+'</strong><small>'+escapeHtml(task.status.replaceAll("_"," "))+'</small></span></label>'
  ).join("") || '<p class="field-help">No eligible tasks are available.</p>';
  const byId = new Map(state.tasks.map((task) => [task.id, task]));
  $("#orchestration-selected-tasks").innerHTML = state.orchestrationTaskOrder.map((id,index) => {
    const task = byId.get(id);
    if (!task) return "";
    return '<li><span class="orchestration-position">'+(index+1)+'</span><strong>'+escapeHtml(task.title)+'</strong><button type="button" class="mini-button" data-move-orchestration-task="'+escapeHtml(id)+'" data-direction="-1" '+(index===0?"disabled":"")+' aria-label="Move '+escapeHtml(task.title)+' up">↑</button><button type="button" class="mini-button" data-move-orchestration-task="'+escapeHtml(id)+'" data-direction="1" '+(index===state.orchestrationTaskOrder.length-1?"disabled":"")+' aria-label="Move '+escapeHtml(task.title)+' down">↓</button><button type="button" class="mini-button" data-remove-orchestration-task="'+escapeHtml(id)+'" aria-label="Remove '+escapeHtml(task.title)+'">×</button></li>';
  }).join("");
};
const loadCentralAgent = async () => {
  const notice = $("#central-agent-notice");
  try {
    const result = await api("/api/central-agent/overview");
    state.centralAgent = result;
    const overview = result.overview || {};
    const context = overview.context || {};
    const tasks = context.open_tasks || [];
    const agents = context.agents || [];
    const knowledge = context.published_knowledge || [];
    const plans = context.orchestration_plans || [];
    $("#central-agent-summary").innerHTML = [
      ["OPEN TASKS", tasks.length],
      ["AVAILABLE AGENTS", agents.filter((item) => item.status === "available").length],
      ["PUBLISHED KNOWLEDGE", knowledge.length],
      ["ACTIVE PLANS", plans.length]
    ].map(([label, value]) => '<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#central-agent-context").innerHTML =
      '<div class="central-agent-context-grid">'+
      '<article><strong>Open tasks</strong><ul>'+(tasks.length ? tasks.slice(0,8).map((item)=>'<li>'+escapeHtml(item.title)+' <small>'+escapeHtml(item.status)+' · '+escapeHtml(item.priority)+'</small></li>').join("") : '<li class="empty-context">No open tasks.</li>')+'</ul></article>'+
      '<article><strong>AI Workforce</strong><ul>'+(agents.length ? agents.slice(0,8).map((item)=>'<li>'+escapeHtml(item.display_name)+' <small>'+escapeHtml(item.role)+' · '+escapeHtml(item.status)+'</small></li>').join("") : '<li class="empty-context">No agent profiles.</li>')+'</ul></article>'+
      '<article><strong>Published Knowledge</strong><ul>'+(knowledge.length ? knowledge.slice(0,8).map((item)=>'<li>'+escapeHtml(item.title)+' <small>Version '+escapeHtml(item.current_version)+'</small></li>').join("") : '<li class="empty-context">No published documents.</li>')+'</ul></article>'+
      '<article><strong>Orchestration plans</strong><ul>'+(plans.length ? plans.slice(0,8).map((item)=>'<li>'+escapeHtml(item.title)+' <small>'+escapeHtml(item.status)+'</small></li>').join("") : '<li class="empty-context">No active plans.</li>')+'</ul></article>'+
      '</div>';
    const intakes = result.intakes || [];
    $("#central-agent-intakes").innerHTML = intakes.length ? intakes.map((item)=>
      '<article class="integration-row"><div><strong>'+escapeHtml(item.task_title || "Task intake")+'</strong><small>'+escapeHtml(item.request_text)+' · '+escapeHtml(item.created_at)+'</small><small>Task: '+escapeHtml(item.task_status || "Unavailable")+' · '+escapeHtml(item.task_priority || "—")+'</small></div><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.toUpperCase())+'</span></article>'
    ).join("") : '<div class="integration-empty">No task intakes have been submitted.</div>';
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm migration 0016 is available before using Central Agent.";
  }
};
const loadAIOffices = async () => {
  const notice = $("#ai-offices-notice");
  try {
    const [officeResult, agentResult, taskResult, knowledgeResult, planResult] = await Promise.all([
      api("/api/ai-offices"), api("/api/agents"), api("/api/tasks?limit=100"),
      api("/api/knowledge?limit=100"), api("/api/orchestration-plans")
    ]);
    state.aiOffices = officeResult.offices || [];
    state.aiOfficeHandoffs = officeResult.handoffs || [];
    state.aiOfficeAgents = agentResult.agents || [];
    state.aiOfficeTasks = taskResult.tasks || [];
    state.aiOfficeKnowledge = knowledgeResult.documents || [];
    state.aiOfficePlans = planResult.plans || [];
    const officeData = await Promise.all(state.aiOffices.map(async (office) => {
      const [members, resources, events] = await Promise.all([
        api("/api/ai-offices/" + encodeURIComponent(office.id) + "/members"),
        api("/api/ai-offices/" + encodeURIComponent(office.id) + "/resources"),
        api("/api/ai-offices/" + encodeURIComponent(office.id) + "/events")
      ]);
      return [office.id, { members: members.members || [], resources: resources.resources || [], events: events.events || [] }];
    }));
    state.aiOfficeData = Object.fromEntries(officeData);
    const activeMembers = Object.values(state.aiOfficeData).reduce((sum, item) => sum + item.members.filter((member) => member.status === "active").length, 0);
    const resourceCount = Object.values(state.aiOfficeData).reduce((sum, item) => sum + item.resources.length, 0);
    const openHandoffs = state.aiOfficeHandoffs.filter((item) => ["proposed", "accepted"].includes(item.status)).length;
    $("#ai-offices-summary").innerHTML = [
      ["OFFICES", state.aiOffices.length], ["ACTIVE MEMBERS", activeMembers],
      ["LINKED RESOURCES", resourceCount], ["OPEN HANDOFFS", openHandoffs]
    ].map(([label, value]) => '<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    const taskOptions = state.aiOfficeTasks.filter((item) => !["completed", "cancelled"].includes(item.status))
      .map((item) => '<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.title)+' · '+escapeHtml(item.status)+'</option>').join("");
    const officeOptions = state.aiOffices.filter((item) => item.status === "active")
      .map((item) => '<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.name)+'</option>').join("");
    $("#ai-office-handoff-form").elements.source_office_id.innerHTML = '<option value="">Choose source</option>'+officeOptions;
    $("#ai-office-handoff-form").elements.target_office_id.innerHTML = '<option value="">Choose target</option>'+officeOptions;
    $("#ai-office-handoff-form").elements.task_id.innerHTML = '<option value="">Choose task</option>'+taskOptions;
    $("#ai-offices-list").innerHTML = state.aiOffices.length ? state.aiOffices.map((office) => {
      const data = state.aiOfficeData[office.id] || { members: [], resources: [], events: [] };
      const memberOptions = state.aiOfficeAgents.filter((agent) => agent.status !== "archived" && !data.members.some((member) => member.agent_id === agent.id && member.status !== "removed"))
        .map((agent) => '<option value="'+escapeHtml(agent.id)+'">'+escapeHtml(agent.display_name)+' · '+escapeHtml(agent.role)+'</option>').join("");
      const resourceOptions = [
        ...state.aiOfficeTasks.map((item) => ({ id:item.id, label:"Task · "+item.title })),
        ...state.aiOfficeKnowledge.map((item) => ({ id:item.id, label:"Knowledge · "+item.title })),
        ...state.aiOfficePlans.map((item) => ({ id:item.id, label:"Plan · "+item.title }))
      ].map((item) => '<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.label)+'</option>').join("");
      const members = data.members.length ? data.members.map((member) =>
        '<div class="ai-office-member"><div><strong>'+escapeHtml(member.agent_name)+'</strong><small>'+escapeHtml(member.agent_role)+' · '+escapeHtml(member.membership_role)+'</small></div><span class="integration-state state-'+escapeHtml(member.status)+'">'+escapeHtml(member.status.toUpperCase())+'</span>'+(member.status === "invited" ? '<button class="mini-button" type="button" data-office-member-status="active" data-membership-id="'+escapeHtml(member.id)+'">Activate</button>' : member.status === "active" ? '<button class="mini-button" type="button" data-office-member-status="removed" data-membership-id="'+escapeHtml(member.id)+'">Remove</button>' : '<button class="mini-button" type="button" data-office-member-status="invited" data-membership-id="'+escapeHtml(member.id)+'">Re-invite</button>')+'</div>'
      ).join("") : '<div class="integration-empty">No office members yet.</div>';
      const resources = data.resources.length ? data.resources.map((item) => '<div class="ai-office-resource"><strong>'+escapeHtml(item.resource_type.replaceAll("_"," "))+'</strong><small>'+escapeHtml(item.resource_id)+'</small></div>').join("") : '<div class="integration-empty">No shared resources linked.</div>';
      const eventRows = data.events.slice(0,6).map((item) => '<div class="ai-office-event"><strong>'+escapeHtml(item.event_type)+'</strong><small>'+escapeHtml(item.created_at)+'</small></div>').join("");
      const statusOptions = ["active","paused","archived"].map((value)=>'<option value="'+value+'" '+(office.status===value?"selected":"")+'>'+value.toUpperCase()+'</option>').join("");
      return '<article class="ai-office-card" data-ai-office-card="'+escapeHtml(office.id)+'"><div class="ai-office-card-heading"><div><span class="agent-type">'+escapeHtml(office.slug)+'</span><h3>'+escapeHtml(office.name)+'</h3><p>'+escapeHtml(office.description || "No description provided.")+'</p></div><span class="integration-state state-'+escapeHtml(office.status)+'">'+escapeHtml(office.status.toUpperCase())+'</span></div><p class="ai-office-responsibilities">'+escapeHtml(office.responsibilities || "Responsibilities not defined.")+'</p><div class="ai-office-metrics"><span>'+escapeHtml(office.active_member_count)+' active members</span><span>'+escapeHtml(office.resource_count)+' linked resources</span><span>'+escapeHtml(office.open_handoff_count)+' open handoffs</span></div><label class="ai-office-status"><span>OFFICE STATUS</span><select data-ai-office-status="'+escapeHtml(office.id)+'">'+statusOptions+'</select></label><details class="ai-office-details"><summary>Members ('+data.members.length+')</summary><div class="ai-office-detail-content">'+members+'<form class="ai-office-inline-form" data-office-member-form="'+escapeHtml(office.id)+'"><select name="agent_id" required><option value="">Invite an agent</option>'+memberOptions+'</select><select name="membership_role"><option value="member">Member</option><option value="lead">Lead</option><option value="specialist">Specialist</option></select><button class="mini-button" type="submit" '+(!memberOptions?"disabled":"")+'>Invite</button></form></div></details><details class="ai-office-details"><summary>Shared resources ('+data.resources.length+')</summary><div class="ai-office-detail-content">'+resources+'<form class="ai-office-inline-form" data-office-resource-form="'+escapeHtml(office.id)+'"><select name="resource_type"><option value="task">Task</option><option value="knowledge">Knowledge</option><option value="orchestration_plan">Orchestration plan</option></select><select name="resource_id" required><option value="">Choose canonical record</option>'+resourceOptions+'</select><button class="mini-button" type="submit">Link</button></form></div></details><details class="ai-office-details"><summary>Recent office activity</summary><div class="ai-office-detail-content">'+(eventRows || '<div class="integration-empty">No office events yet.</div>')+'</div></details></article>';
    }).join("") : '<div class="integration-empty">No AI Offices created yet. Define an office to establish a responsibility boundary.</div>';
    $("#ai-office-handoffs").innerHTML = state.aiOfficeHandoffs.length ? state.aiOfficeHandoffs.map((item) => {
      const options = ["proposed","accepted","declined","cancelled","completed"].map((value)=>'<option value="'+value+'" '+(item.status===value?"selected":"")+'>'+value.toUpperCase()+'</option>').join("");
      return '<article class="integration-row"><div><strong>'+escapeHtml(item.source_office_name)+' → '+escapeHtml(item.target_office_name)+'</strong><small>'+escapeHtml(item.task_title)+' · '+escapeHtml(item.notes || "No handoff notes")+'</small></div><label class="assignment-status-label"><span>HANDOFF</span><select data-office-handoff-status="'+escapeHtml(item.id)+'">'+options+'</select></label><button class="mini-button" type="button" data-save-office-handoff="'+escapeHtml(item.id)+'">Update</button></article>';
    }).join("") : '<div class="integration-empty">No cross-office handoffs have been proposed.</div>';
    filterAIOffices();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm migration 0017 is available before using AI Offices.";
  }
};
const filterAIOffices = () => {
  const query = state.query.trim().toLowerCase();
  for (const item of $("#ai-offices-list").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
  for (const item of $("#ai-office-handoffs").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
};
const loadMessenger = async () => {
  const notice = $("#messenger-notice");
  try {
    const [conversations, agents, tasks, offices, plans] = await Promise.all([
      api("/api/conversations"), api("/api/agents"), api("/api/tasks?limit=100"),
      api("/api/ai-offices"), api("/api/orchestration-plans")
    ]);
    state.conversations = conversations.conversations || [];
    state.messengerAgents = agents.agents || [];
    state.messengerTasks = tasks.tasks || [];
    state.messengerOffices = offices.offices || [];
    state.messengerPlans = plans.plans || [];
    $("#messenger-count").textContent = state.conversations.length + " conversations";
    $("#conversation-list").innerHTML = state.conversations.length ? state.conversations.map((item) =>
      '<button class="conversation-item '+(item.id===state.selectedConversationId?"selected":"")+'" type="button" data-open-conversation="'+escapeHtml(item.id)+'"><span class="conversation-item-top"><strong>'+escapeHtml(item.title)+'</strong><span class="integration-state state-'+escapeHtml(item.status)+'">'+escapeHtml(item.status.toUpperCase())+'</span></span><small>'+(item.last_message?escapeHtml(item.last_message):"No messages yet")+'</small><span class="conversation-item-meta">'+escapeHtml(item.participant_count)+' participants · '+escapeHtml(item.last_message_at || item.created_at)+(Number(item.unread_count)>0?' · '+escapeHtml(item.unread_count)+' unread':'')+'</span></button>'
    ).join("") : '<div class="integration-empty">No conversations yet. Create one to start an internal discussion.</div>';
    $("#messenger-create-form").elements.agent_ids.innerHTML = state.messengerAgents.filter((agent)=>agent.status!=="archived")
      .map((agent)=>'<option value="'+escapeHtml(agent.id)+'">'+escapeHtml(agent.display_name)+' · '+escapeHtml(agent.role)+'</option>').join("");
    populateMessengerContextOptions();
    if (state.selectedConversationId && state.conversations.some((item)=>item.id===state.selectedConversationId)) {
      await openMessengerConversation(state.selectedConversationId);
    } else {
      state.selectedConversationId = null;
      state.activeConversation = null;
      $("#messenger-empty").hidden = false;
      $("#messenger-thread-content").hidden = true;
    }
    filterMessenger();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm migration 0018 is available before using Messenger.";
  }
};
const populateMessengerContextOptions = () => {
  const form = $("#messenger-create-form");
  const type = form.elements.context_type.value;
  const options = type === "task" ? state.messengerTasks.map((item)=>({id:item.id,label:item.title}))
    : type === "ai_office" ? state.messengerOffices.map((item)=>({id:item.id,label:item.name}))
    : type === "orchestration_plan" ? state.messengerPlans.map((item)=>({id:item.id,label:item.title})) : [];
  form.elements.context_id.innerHTML = '<option value="">Choose a context record</option>'+options.map((item)=>'<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.label)+'</option>').join("");
  form.elements.context_id.disabled = !type;
};
const openMessengerConversation = async (conversationId) => {
  const conversation = state.conversations.find((item)=>item.id===conversationId);
  if (!conversation) return;
  state.selectedConversationId = conversationId;
  state.activeConversation = conversation;
  const result = await api("/api/conversations/"+encodeURIComponent(conversationId)+"/messages");
  $("#messenger-empty").hidden = true;
  $("#messenger-thread-content").hidden = false;
  $("#messenger-thread-title").textContent = conversation.title;
  const context = conversation.context_type ? conversation.context_type.replaceAll("_"," ")+" · "+conversation.context_id : "Internal workspace conversation";
  $("#messenger-thread-context").textContent = context+" · "+conversation.status;
  $("#messenger-archive").textContent = conversation.status === "archived" ? "Reopen" : "Archive";
  $("#messenger-message-body").disabled = conversation.status !== "active";
  $("#messenger-message-form").querySelector("button").disabled = conversation.status !== "active";
  const messages = result.messages || [];
  $("#messenger-messages").innerHTML = messages.length ? messages.map((item)=>
    '<article class="messenger-message '+(item.sender_type==="owner"?"own-message":"agent-message")+'"><div class="messenger-message-meta"><strong>'+escapeHtml(item.sender_name)+'</strong><small>'+escapeHtml(item.created_at)+'</small></div><p>'+escapeHtml(item.body)+'</p></article>'
  ).join("") : '<div class="integration-empty">No messages yet. Send the first update.</div>';
  $("#messenger-messages").scrollTop = $("#messenger-messages").scrollHeight;
  await api("/api/conversations/"+encodeURIComponent(conversationId)+"/read",{method:"POST",body:"{}"});
  const index = state.conversations.findIndex((item)=>item.id===conversationId);
  if (index >= 0) state.conversations[index].unread_count = 0;
  $("#conversation-list").querySelectorAll("[data-open-conversation]").forEach((button)=>button.classList.toggle("selected",button.dataset.openConversation===conversationId));
};
const filterMessenger = () => {
  const query = state.query.trim().toLowerCase();
  for (const item of $("#conversation-list").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
};
const loadAutomation = async () => {
  const notice = $("#automation-notice");
  try {
    const result = await api("/api/automations");
    state.automationWorkflows = result.workflows || [];
    const workflowEntries = await Promise.all(state.automationWorkflows.map(async (workflow) => {
      const [runs, versions] = await Promise.all([
        api("/api/automations/" + encodeURIComponent(workflow.id) + "/runs"),
        api("/api/automations/" + encodeURIComponent(workflow.id) + "/versions")
      ]);
      return [workflow.id, { runs: runs.runs || [], versions: versions.versions || [] }];
    }));
    state.automationRuns = Object.fromEntries(workflowEntries.map(([id, data]) => [id, data.runs]));
    state.automationVersions = Object.fromEntries(workflowEntries.map(([id, data]) => [id, data.versions]));
    const runs = Object.values(state.automationRuns).flat();
    $("#automation-summary").innerHTML = [
      ["WORKFLOWS", state.automationWorkflows.length],
      ["READY", state.automationWorkflows.filter((item)=>item.status==="ready").length],
      ["DRY-RUN PLANS", runs.length],
      ["APPROVAL-BLOCKED", runs.filter((item)=>Number(item.requires_approval)===1).length]
    ].map(([label,value])=>'<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#automation-workflows").innerHTML = state.automationWorkflows.length ? state.automationWorkflows.map((workflow) => {
      let definition = { steps: [] };
      try { definition = JSON.parse(workflow.definition_json || "{}"); } catch { definition = { steps: [] }; }
      const steps = Array.isArray(definition.steps) ? definition.steps : [];
      const statusOptions = ["draft","ready","paused","archived"].map((value)=>'<option value="'+value+'" '+(workflow.status===value?"selected":"")+'>'+value.toUpperCase()+'</option>').join("");
      const workflowRuns = state.automationRuns[workflow.id] || [];
      const versions = state.automationVersions[workflow.id] || [];
      const versionRows = versions.map((version)=>'<div class="automation-version-row"><strong>Version '+escapeHtml(version.version_number)+'</strong><small>'+escapeHtml(version.definition_hash)+' · '+escapeHtml(version.created_at)+'</small></div>').join("");
      const runRows = workflowRuns.length ? workflowRuns.map((run)=>
        '<article class="automation-run"><div><strong>Dry-run plan · '+escapeHtml(run.status.toUpperCase())+'</strong><small>Version '+escapeHtml(run.version_number)+' · '+escapeHtml(run.step_count)+' steps · '+escapeHtml(run.created_at)+'</small><small>'+(Number(run.requires_approval)===1?"Approval required before any future execution.":"Read-only plan; no action executed.")+'</small></div><div class="automation-run-actions"><button class="mini-button" type="button" data-inspect-automation-run="'+escapeHtml(run.id)+'">Inspect</button>'+(run.status==="planned"?'<button class="mini-button" type="button" data-cancel-automation-run="'+escapeHtml(run.id)+'">Cancel</button>':'')+'</div><div class="automation-run-steps" data-automation-run-steps="'+escapeHtml(run.id)+'" hidden></div></article>'
      ).join("") : '<div class="integration-empty">No dry-run plans recorded.</div>';
      return '<article class="automation-workflow-card" data-automation-card="'+escapeHtml(workflow.id)+'"><div class="automation-workflow-heading"><div><span class="agent-type">VERSION '+escapeHtml(workflow.current_version)+'</span><h3>'+escapeHtml(workflow.name)+'</h3><p>'+escapeHtml(workflow.description || "No description provided.")+'</p></div><span class="integration-state state-'+escapeHtml(workflow.status)+'">'+escapeHtml(workflow.status.toUpperCase())+'</span></div><div class="automation-step-list">'+steps.map((step,index)=>'<div class="automation-step"><span>'+(index+1)+'</span><div><strong>'+escapeHtml(step.action_type)+'</strong><small>'+escapeHtml(step.risk_level)+' · '+escapeHtml(step.timeout_ms)+' ms · '+escapeHtml(step.retry_limit)+' retries</small></div><span class="integration-state '+(step.risk_level==="read"?"state-connected":"state-blocked")+'">'+(step.risk_level==="read"?"PLAN":"BLOCKED")+'</span></div>').join("")+'</div><div class="automation-workflow-controls"><label><span>WORKFLOW STATUS</span><select data-automation-status="'+escapeHtml(workflow.id)+'">'+statusOptions+'</select></label><button class="mini-button" type="button" data-plan-automation="'+escapeHtml(workflow.id)+'" '+(workflow.status!=="ready"?"disabled":"") +'>Create dry-run plan</button></div><details class="automation-version-history"><summary>Version history ('+versions.length+')</summary><div class="automation-version-list">'+versionRows+'</div></details><details class="automation-version-editor"><summary>Create immutable next version</summary><form class="automation-version-form" data-automation-version-form="'+escapeHtml(workflow.id)+'"><textarea name="steps_json" rows="8" spellcheck="false">'+escapeHtml(JSON.stringify(steps,null,2))+'</textarea><button class="mini-button" type="submit" '+(!["draft","paused"].includes(workflow.status)?"disabled":"")+'>Save next version</button><small>Only draft or paused workflows can receive a new version.</small></form></details><form class="automation-trigger-form" data-automation-trigger-form="'+escapeHtml(workflow.id)+'"><select name="trigger_type"><option value="manual">Manual trigger</option><option value="schedule">Schedule trigger</option><option value="event">Event trigger</option></select><input name="config_json" maxlength="2000" value="{}" aria-label="Trigger configuration JSON"><button class="mini-button" type="submit">Add disabled trigger</button></form><div class="automation-runs"><strong>Run history</strong>'+runRows+'</div></article>';
    }).join("") : '<div class="integration-empty">No automation workflows defined. Save a workflow to begin versioned planning.</div>';
    filterAutomation();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm migration 0019 is available before using Automation.";
  }
};
const filterAutomation = () => {
  const query = state.query.trim().toLowerCase();
  for (const item of $("#automation-workflows").children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
};
const loadAIProviders = async () => {
  const notice = $("#ai-providers-notice");
  try {
    const result = await api("/api/ai-providers");
    state.aiProviders = result;
    const connections = result.connections || [];
    const models = result.models || [];
    const routes = result.routingProfiles || [];
    $("#ai-providers-summary").innerHTML = [
      ["PROVIDERS", (result.catalog || []).length],
      ["CONNECTIONS", connections.length],
      ["MODEL PROFILES", models.length],
      ["ROUTING PROFILES", routes.length]
    ].map(([label,value])=>'<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#ai-provider-catalog").innerHTML = (result.catalog || []).map((provider)=>
      '<article class="ai-provider-catalog-card"><div><strong>'+escapeHtml(provider.name)+'</strong><small>'+escapeHtml(provider.protocol.replaceAll("_"," "))+'</small><p>'+escapeHtml(provider.description)+'</p></div><div class="ai-provider-capabilities">'+provider.capabilities.map((cap)=>'<span>'+escapeHtml(cap.replaceAll("_"," "))+'</span>').join("")+'</div><span class="integration-state state-blocked">CONFIGURATION ONLY</span></article>'
    ).join("");
    $("#ai-provider-connections").innerHTML = connections.length ? connections.map((connection)=>{
      const provider = (result.catalog || []).find((item)=>item.key===connection.provider_key);
      const credential = connection.provider_key === "cloudflare_workers_ai" ? '<div class="field-help">Uses a Worker binding; no API key is accepted.</div>' :
        '<form class="ai-provider-credential-form" data-ai-provider-credential="'+escapeHtml(connection.id)+'"><label>API credential<input name="credential" type="password" autocomplete="new-password" maxlength="16384" required placeholder="Enter credential to store encrypted"></label><button class="mini-button" type="submit">'+(connection.credential_ref?"Rotate encrypted credential":"Store encrypted credential")+'</button></form>';
      return '<article class="ai-provider-connection-card"><div class="ai-provider-card-heading"><div><strong>'+escapeHtml(connection.display_name)+'</strong><small>'+escapeHtml(provider?.name || connection.provider_key)+' · '+escapeHtml(connection.account_label || "No account label")+'</small></div><span class="integration-state state-'+escapeHtml(connection.status)+'">'+escapeHtml(connection.status.toUpperCase())+'</span></div><div class="ai-provider-card-meta"><span>Credential: '+(connection.credential_ref?"Encrypted and stored":"Not stored")+'</span><span>Execution: DISABLED</span></div>'+credential+(connection.credential_ref?'<button class="mini-button" type="button" data-revoke-ai-provider-credential="'+escapeHtml(connection.id)+'">Revoke credential</button>':'')+'</article>';
    }).join("") : '<div class="integration-empty">No AI provider connections configured.</div>';
    const connectionOptions = connections.map((item)=>'<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.display_name)+' · '+escapeHtml(item.provider_key)+'</option>').join("");
    $("#ai-model-profile-form").elements.connection_id.innerHTML = '<option value="">Choose a connection</option>'+connectionOptions;
    const modelOptions = models.map((item)=>'<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.display_name)+' · '+escapeHtml(item.model_key)+'</option>').join("");
    $("#ai-routing-profile-form").elements.primary_model_profile_id.innerHTML = '<option value="">Choose primary model</option>'+modelOptions;
    $("#ai-routing-profile-form").elements.fallback_profile_ids.innerHTML = modelOptions;
    $("#ai-model-profiles").innerHTML = models.length ? models.map((model)=>{
      const capabilities = model.capabilities || [];
      return '<article class="ai-model-profile-card"><div><strong>'+escapeHtml(model.display_name)+'</strong><small>'+escapeHtml(model.provider_name)+' · '+escapeHtml(model.model_key)+'</small><div class="ai-provider-capabilities">'+capabilities.map((cap)=>'<span>'+escapeHtml(cap.replaceAll("_"," "))+'</span>').join("")+'</div></div><span class="integration-state state-'+escapeHtml(model.status)+'">'+escapeHtml(model.status.toUpperCase())+'</span><small>'+escapeHtml(model.context_window || "Context window not set")+' · EXECUTION DISABLED</small></article>';
    }).join("") : '<div class="integration-empty">No model profiles configured.</div>';
    $("#ai-routing-profiles").innerHTML = routes.length ? routes.map((route)=>
      '<article class="ai-routing-profile-card"><div><strong>'+escapeHtml(route.name)+'</strong><small>'+escapeHtml(route.purpose)+' · Version '+escapeHtml(route.version_number)+'</small></div><span class="integration-state state-'+escapeHtml(route.status)+'">'+escapeHtml(route.status.toUpperCase())+'</span><small>Primary: '+escapeHtml(models.find((model)=>model.id===route.primary_model_profile_id)?.display_name || route.primary_model_profile_id)+' · '+escapeHtml((route.fallback_profile_ids || []).length)+' fallback(s) · EXECUTION DISABLED</small><button class="mini-button" type="button" data-preview-ai-route="'+escapeHtml(route.id)+'">Preview route</button></article>'
    ).join("") : '<div class="integration-empty">No routing profiles configured.</div>';
    $("#ai-provider-events").innerHTML = (result.events || []).length ? result.events.map((event)=>
      '<article class="integration-row"><div><strong>'+escapeHtml(event.event_type)+'</strong><small>'+escapeHtml(event.created_at)+'</small></div><span class="integration-state state-catalog">'+escapeHtml(event.connection_id || "Policy")+'</span></article>'
    ).join("") : '<div class="integration-empty">No AI provider configuration events recorded.</div>';
    filterAIProviders();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm migration 0020 is available before using AI Providers.";
  }
};
const filterAIProviders = () => {
  const query = state.query.trim().toLowerCase();
  for (const selector of ["#ai-provider-catalog","#ai-provider-connections","#ai-model-profiles","#ai-routing-profiles","#ai-provider-events"]) {
    for (const item of $(selector).children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
  }
};
const loadMCPRegistry = async () => {
  const notice = $("#mcp-notice");
  try {
    const result = await api("/api/mcp");
    state.mcpRegistry = result;
    const servers = result.servers || [];
    const tools = result.tools || [];
    $("#mcp-summary").innerHTML = [
      ["SERVERS", servers.length],
      ["REVIEWED / TRUSTED", servers.filter((item)=>["reviewed","trusted"].includes(item.trust_level)).length],
      ["TOOL METADATA", tools.length],
      ["ENABLED TOOLS", tools.filter((item)=>Number(item.enabled)===1).length]
    ].map(([label,value])=>'<div class="integration-summary-card"><span>'+escapeHtml(label)+'</span><strong>'+escapeHtml(value)+'</strong></div>').join("");
    $("#mcp-servers").innerHTML = servers.length ? servers.map((server)=>{
      const serverTools = tools.filter((item)=>item.server_id===server.id);
      const scopes = server.granted_scopes || [];
      const trustOptions = ["unreviewed","reviewed","trusted"].map((value)=>'<option value="'+value+'" '+(server.trust_level===value?"selected":"")+'>'+value.toUpperCase()+'</option>').join("");
      const statusOptions = ["configured","disabled","revoked"].map((value)=>'<option value="'+value+'" '+(server.status===value?"selected":"")+'>'+value.toUpperCase()+'</option>').join("");
      const credentialForm = server.status === "revoked" ? '<small>Server revoked. Credentials should be removed.</small>' :
        '<form class="mcp-credential-form" data-mcp-credential="'+escapeHtml(server.id)+'"><label>Server credential<input name="credential" type="password" autocomplete="new-password" maxlength="16384" required placeholder="Store or rotate encrypted credential"></label><button class="mini-button" type="submit">'+(server.credential_stored?"Rotate credential":"Store encrypted credential")+'</button></form>';
      const toolForm = server.status === "revoked" ? "" :
        '<details class="mcp-tool-editor"><summary>Register tool metadata</summary><form class="mcp-tool-form" data-mcp-tool-form="'+escapeHtml(server.id)+'"><label>Tool name<input name="name" maxlength="120" required placeholder="tool_name"></label><label>Description<input name="description" maxlength="2000" placeholder="What this tool is intended to do"></label><label>Risk<select name="risk_level"><option value="read">Read</option><option value="write">Write</option><option value="sensitive">Sensitive</option><option value="external_execution">External execution</option><option value="paid_ai">Paid AI</option></select></label><label>Input schema JSON<textarea name="input_schema" rows="5" required>{"type":"object","properties":{}}</textarea></label><label>Output schema JSON<textarea name="output_schema" rows="4">{"type":"object","properties":{}}</textarea></label><button class="mini-button" type="submit">Save disabled tool metadata</button></form></details>';
      return '<article class="mcp-server-card"><div class="mcp-server-heading"><div><strong>'+escapeHtml(server.name)+'</strong><small>'+escapeHtml(server.transport.replaceAll("_"," "))+' · '+escapeHtml(server.endpoint_url)+'</small></div><span class="integration-state state-'+escapeHtml(server.health_status)+'">'+escapeHtml(server.health_status.toUpperCase())+'</span></div><div class="mcp-server-meta"><span>Trust: '+escapeHtml(server.trust_level)+'</span><span>Tools: '+escapeHtml(server.tool_count)+'</span><span>Credential: '+(server.credential_stored?"Encrypted":"Not stored")+'</span><span>Execution: DISABLED</span></div><div class="mcp-scope-list">'+scopes.map((scope)=>'<span>'+escapeHtml(scope)+'</span>').join("")+'</div><div class="mcp-server-controls"><label>Trust<select data-mcp-trust="'+escapeHtml(server.id)+'">'+trustOptions+'</select></label><label>Status<select data-mcp-status="'+escapeHtml(server.id)+'">'+statusOptions+'</select></label></div>'+credentialForm+(server.credential_stored?'<button class="mini-button" type="button" data-revoke-mcp-credential="'+escapeHtml(server.id)+'">Revoke credential</button>':'')+toolForm+'</article>';
    }).join("") : '<div class="integration-empty">No MCP servers registered. Add endpoint metadata to start a reviewable registry.</div>';
    $("#mcp-tools").innerHTML = tools.length ? tools.map((tool)=>
      '<article class="mcp-tool-card"><div><strong>'+escapeHtml(tool.tool_name)+'</strong><small>'+escapeHtml(tool.server_name)+' · '+escapeHtml(tool.description || "No description")+'</small></div><div class="mcp-tool-meta"><span class="integration-state state-blocked">'+escapeHtml(tool.risk_level.toUpperCase())+'</span><span class="integration-state state-blocked">DISABLED</span></div><button class="mini-button" type="button" data-preview-mcp-tool="'+escapeHtml(tool.id)+'">Preview schema</button></article>'
    ).join("") : '<div class="integration-empty">No tool metadata registered.</div>';
    $("#mcp-events").innerHTML = (result.events || []).length ? result.events.map((event)=>
      '<article class="integration-row"><div><strong>'+escapeHtml(event.event_type)+'</strong><small>'+escapeHtml(event.created_at)+'</small></div><span class="integration-state state-catalog">'+escapeHtml(event.server_id || "Registry")+'</span></article>'
    ).join("") : '<div class="integration-empty">No MCP registry events recorded.</div>';
    filterMCP();
    notice.textContent = "";
  } catch (error) {
    notice.textContent = error.message + " Confirm migration 0021 is available before using MCP.";
  }
};
const loadAdmin = async () => {
  const notice = $("#admin-notice");
  try {
    const result = await api("/api/admin");
    state.adminData = result;
    const profile = result.profile || {};
    const preferences = result.preferences || {};
    const notifications = result.notifications || {};
    const theme = preferences.theme || "system";
    const useLight = theme === "light" || (theme === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
    document.body.classList.toggle("light", Boolean(useLight));
    document.body.classList.toggle("compact", preferences.density === "compact");
    const profileForm = $("#admin-profile-form");
    const preferenceForm = $("#admin-preferences-form");
    const notificationForm = $("#admin-notifications-form");
    for (const key of ["organization_display_name","contact_label","timezone"]) profileForm.elements[key].value = profile[key] || "";
    for (const key of ["theme","density","date_format","default_landing_view"]) preferenceForm.elements[key].value = preferences[key] || preferenceForm.elements[key].options[0].value;
    notificationForm.elements.tasks.checked = Number(notifications.in_app_tasks) === 1;
    notificationForm.elements.approvals.checked = Number(notifications.in_app_approvals) === 1;
    notificationForm.elements.security.checked = Number(notifications.in_app_security) === 1;
    notificationForm.elements.automation.checked = Number(notifications.in_app_automation) === 1;
    $("#admin-roles").innerHTML = (result.roles || []).reduce((groups, item) => {
      const existing = groups.find((group) => group.role === item.role);
      if (existing) existing.permissions.push(item.permission_key);
      else groups.push({ role: item.role, permissions: [item.permission_key] });
      return groups;
    }, []).map((group) => '<article class="admin-role-card"><strong>'+escapeHtml(group.role.toUpperCase())+'</strong><small>'+escapeHtml(group.permissions.join(" · "))+'</small></article>').join("");
    $("#admin-members").innerHTML = (result.members || []).map((member) =>
      '<div class="admin-member-row"><strong>'+(member.role === "owner" ? "Workspace owner" : "Workspace member")+'</strong><span>'+escapeHtml(member.role.toUpperCase())+' · '+escapeHtml(member.status.toUpperCase())+'</span></div>'
    ).join("") || '<div class="integration-empty">No membership records.</div>';
    $("#admin-events").innerHTML = (result.events || []).map((event) =>
      '<div class="integration-list-row"><div><strong>'+escapeHtml(event.event_type)+'</strong><small>'+escapeHtml(event.target_type)+' · '+escapeHtml(event.created_at)+'</small></div><span class="integration-state state-active">RECORDED</span></div>'
    ).join("") || '<div class="integration-empty">No administrative changes recorded.</div>';
    notice.textContent = result.membership_management_enabled ? "" : "Role definitions are read-only. Member invitations and delegated access are not enabled.";
  } catch (error) { notice.textContent = error.message + " Confirm migration 0022 is available."; }
};
const filterAdmin = () => {
  const query = state.query.trim().toLowerCase();
  for (const selector of ["#admin-roles","#admin-members","#admin-events"]) {
    for (const item of $(selector).children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
  }
};
const filterMCP = () => {
  const query = state.query.trim().toLowerCase();
  for (const selector of ["#mcp-servers","#mcp-tools","#mcp-events"]) {
    for (const item of $(selector).children) item.hidden = Boolean(query) && !item.textContent.toLowerCase().includes(query);
  }
};
const setView = (view) => {
  state.view = view;
  document.querySelectorAll("[data-view]").forEach((button) => button.classList.toggle("active", button.dataset.view === view));
  const integrations = view === "integrations";
  const approvals = view === "approvals";
  const tasks = view === "tasks";
  const workforce = view === "workforce";
  const orchestrator = view === "orchestrator";
  const analytics = view === "analytics";
  const monitoring = view === "monitoring";
  const knowledge = view === "knowledge";
  const centralAgent = view === "central-agent";
  const aiOffices = view === "ai-offices";
  const messenger = view === "messenger";
  const automation = view === "automation";
  const aiProviders = view === "ai-providers";
  const mcp = view === "mcp";
  const admin = view === "admin";
  $(".projects-section").hidden = integrations || approvals || tasks || workforce || orchestrator || analytics || monitoring || knowledge || centralAgent || aiOffices || messenger || automation || aiProviders || mcp || admin;
  $("#integrations-section").hidden = !integrations;
  $("#approvals-section").hidden = !approvals;
  $("#task-section").hidden = !tasks;
  $("#workforce-section").hidden = !workforce;
  $("#orchestrator-section").hidden = !orchestrator;
  $("#analytics-section").hidden = !analytics;
  $("#monitoring-section").hidden = !monitoring;
  $("#knowledge-section").hidden = !knowledge;
  $("#central-agent-section").hidden = !centralAgent;
  $("#ai-offices-section").hidden = !aiOffices;
  $("#messenger-section").hidden = !messenger;
  $("#automation-section").hidden = !automation;
  $("#ai-providers-section").hidden = !aiProviders;
  $("#mcp-section").hidden = !mcp;
  $("#admin-section").hidden = !admin;
  $("#add-project").hidden = integrations || approvals || tasks || workforce || orchestrator || analytics || monitoring || knowledge || centralAgent || aiOffices || messenger || automation || aiProviders || mcp || admin;
  $("#add-task").hidden = !tasks;
  $("#add-agent").hidden = !workforce;
  $("#add-orchestration-plan").hidden = !orchestrator;
  $("#add-knowledge").hidden = !knowledge;
  $("#add-central-agent-intake").hidden = !centralAgent;
  $("#add-ai-office").hidden = !aiOffices;
  $("#add-conversation").hidden = !messenger;
  $("#add-automation").hidden = !automation;
  $("#add-ai-provider").hidden = !aiProviders;
  $("#add-mcp-server").hidden = !mcp;
  if (integrations) { loadIntegrations(); return; }
  if (approvals) { loadApprovals(); return; }
  if (tasks) { loadTasks(); return; }
  if (workforce) { loadWorkforce(); return; }
  if (orchestrator) { loadOrchestrator(); return; }
  if (analytics) { loadAnalytics(); return; }
  if (monitoring) { loadMonitoring(); return; }
  if (knowledge) { loadKnowledge(); return; }
  if (centralAgent) { loadCentralAgent(); return; }
  if (aiOffices) { loadAIOffices(); return; }
  if (messenger) { loadMessenger(); return; }
  if (automation) { loadAutomation(); return; }
  if (aiProviders) { loadAIProviders(); return; }
  if (mcp) { loadMCPRegistry(); return; }
  if (admin) { loadAdmin(); return; }
  render();
};
const render = () => {
  updateOverview();
  const q = state.query.trim().toLowerCase();
  const projectById = new Map(state.projects.map((item) => [item.id, item]));
  const childrenByParent = new Map();
  for (const project of state.projects) {
    const key = project.parent_id || null;
    const items = childrenByParent.get(key) || [];
    items.push(project);
    childrenByParent.set(key, items);
  }
  for (const items of childrenByParent.values()) items.sort((a, b) => a.sort_order - b.sort_order || a.name.localeCompare(b.name));

  const matches = new Set();
  for (const project of state.projects) {
    const workspaceAllowed = (!state.kind || project.kind === state.kind) && (!state.status || (project.status || "active") === state.status);
    const projectMatch = workspaceAllowed && (!q || [project.name, project.description, project.notes, project.kind, project.status].join(" ").toLowerCase().includes(q));
    const matchingShortcuts = workspaceAllowed && (project.shortcuts || []).some((item) => {
      if (state.view === "favorites" && !item.favorite) return false;
      if (state.view === "recent" && !state.recent.includes(item.id)) return false;
      if (state.category && item.category !== state.category) return false;
      if (state.environment && (item.environment || "other") !== state.environment) return false;
      return !q || [item.title, item.url, item.category, item.environment, item.provider, item.description].join(" ").toLowerCase().includes(q);
    });
    if (state.view === "all" ? (projectMatch || matchingShortcuts) : matchingShortcuts) matches.add(project.id);
  }
  const included = new Set(matches);
  for (const id of matches) {
    let parentId = projectById.get(id)?.parent_id;
    const visited = new Set([id]);
    while (parentId && projectById.has(parentId) && !visited.has(parentId)) {
      included.add(parentId);
      visited.add(parentId);
      parentId = projectById.get(parentId)?.parent_id || null;
    }
  }

  $("#section-title").textContent = ({all:"All projects",favorites:"Favorites",recent:"Recently opened"})[state.view];
  $("#section-subtitle").textContent = ({all:"A structured view of everything you are building.",favorites:"The destinations you have marked as important.",recent:"Pick up where you left off."})[state.view];
  const pinned = state.projects.flatMap((project) => (project.shortcuts || []).filter((shortcut) => shortcut.favorite).map((shortcut) => ({...shortcut, projectName:project.name}))).slice(0,6);
  $("#quick-links").innerHTML = pinned.length ? pinned.map((shortcut) => '<a class="quick-link" href="'+escapeHtml(shortcut.url)+'" target="_blank" rel="noopener noreferrer" title="'+escapeHtml(shortcut.projectName)+'">'+escapeHtml(shortcut.title)+'</a>').join("") : '<span class="quick-empty">Mark a shortcut as a favorite to pin it here.</span>';
  if (!included.size) { grid.innerHTML = '<div class="empty">No matching projects or shortcuts yet.<br>Add a project, save a favorite, or adjust your search.</div>'; return; }

  const renderNode = (project, depth = 0) => {
    const collapsed = Boolean(state.collapsed[project.id]);
    const workspaceAllowed = (!state.kind || project.kind === state.kind) && (!state.status || (project.status || "active") === state.status);
    const children = (childrenByParent.get(project.id) || []).filter((child) => included.has(child.id));
    const shortcuts = (project.shortcuts || []).filter((item) => {
      if (!workspaceAllowed) return false;
      if (state.view === "favorites" && !item.favorite) return false;
      if (state.view === "recent" && !state.recent.includes(item.id)) return false;
      if (state.category && item.category !== state.category) return false;
      if (state.environment && (item.environment || "other") !== state.environment) return false;
      return !q || [item.title,item.url,item.category,item.environment,item.provider,item.description].join(" ").toLowerCase().includes(q);
    }).map((s) => '<div class="shortcut" data-shortcut="'+escapeHtml(s.id)+'"><a class="shortcut-main" href="'+escapeHtml(s.url)+'" target="_blank" rel="noopener noreferrer"><span class="shortcut-title">'+escapeHtml(s.title)+'</span><span class="shortcut-meta">'+escapeHtml(s.category)+' · '+escapeHtml(s.environment || "other")+(s.provider?" · "+escapeHtml(s.provider):"")+' · '+escapeHtml(s.description || new URL(s.url).hostname)+'</span></a><button class="mini-button shortcut-star '+(s.favorite?"on":"")+'" aria-label="'+(s.favorite?"Remove from favorites":"Add to favorites")+'" title="Favorite">'+(s.favorite?"★":"☆")+'</button><button class="mini-button move-shortcut-up" aria-label="Move shortcut up" title="Move up">↑</button><button class="mini-button move-shortcut-down" aria-label="Move shortcut down" title="Move down">↓</button><button class="mini-button edit-shortcut" aria-label="Edit shortcut" title="Edit">✎</button><button class="shortcut-delete" aria-label="Delete shortcut" title="Delete">×</button></div>').join("");
    const parent = project.parent_id ? projectById.get(project.parent_id) : null;
    const card = '<article class="project-card" data-project="'+escapeHtml(project.id)+'" data-depth="'+depth+'" style="--tree-depth:'+depth+'"><div class="project-head"><div class="project-icon">'+escapeHtml(project.icon || "◇")+'</div><div class="project-info"><div class="project-labels"><span class="project-kind">'+escapeHtml(({business:"BUSINESS",project:"PROJECT",system:"SYSTEM"})[project.kind] || "PROJECT")+'</span><span class="project-status status-'+escapeHtml(project.status || "active")+'">'+escapeHtml(project.status || "active")+'</span>'+(parent?'<span class="project-parent">↳ '+escapeHtml(parent.name)+'</span>':'')+(children.length?'<span class="project-parent">'+children.length+' sub-workspaces</span>':'')+'</div><h3>'+escapeHtml(project.name)+'</h3><p>'+escapeHtml(project.description)+'</p></div><div class="card-actions">'+(children.length?'<button class="mini-button collapse-project" title="Expand or collapse descendants" aria-label="'+(collapsed?"Expand":"Collapse")+' child workspaces" aria-expanded="'+(!collapsed)+'">'+(collapsed?"＋":"−")+'</button>':'')+'<button class="mini-button move-project-up" title="Move project up" aria-label="Move project up">↑</button><button class="mini-button move-project-down" title="Move project down" aria-label="Move project down">↓</button><button class="mini-button edit-project" title="Edit project" aria-label="Edit '+escapeHtml(project.name)+'">✎</button><button class="mini-button delete-project" title="Delete project" aria-label="Delete project">×</button></div></div>'+(collapsed?'':'<div class="project-body">'+(project.notes?'<p class="project-note">'+escapeHtml(project.notes)+'</p>':'')+'<div class="shortcut-list">'+shortcuts+'</div><button class="add-shortcut">＋ Add shortcut</button></div>')+'</article>';
    const nested = !collapsed && children.length ? '<div class="project-children" role="group">'+children.map((child) => renderNode(child, depth + 1)).join("")+'</div>' : '';
    return '<div class="project-tree-node">'+card+nested+'</div>';
  };
  const roots = state.projects.filter((project) => included.has(project.id) && (!project.parent_id || !included.has(project.parent_id)));
  grid.innerHTML = roots.map((project) => renderNode(project)).join("");
};
const reorder = async (items, currentId, direction, endpoint) => {
  const ordered = [...items].sort((a,b)=>a.sort_order-b.sort_order);
  const index = ordered.findIndex((item)=>item.id===currentId), targetIndex=index+direction;
  if (index<0 || targetIndex<0 || targetIndex>=ordered.length) return;
  const [moving] = ordered.splice(index,1);
  ordered.splice(targetIndex,0,moving);
  await Promise.all(ordered.map((item,order)=>api(endpoint(item.id),{method:"PATCH",body:JSON.stringify({sort_order:order})})));
  await load();
};
$("#search").addEventListener("input", (event) => { state.query = event.target.value; if (state.view === "integrations") filterIntegrations(); else if (state.view === "approvals") filterApprovals(); else if (state.view === "tasks") renderTasks(); else if (state.view === "workforce") filterWorkforce(); else if (state.view === "orchestrator") filterOrchestrator(); else if (state.view === "analytics") filterAnalytics(); else if (state.view === "monitoring") filterMonitoring(); else if (state.view === "knowledge") renderKnowledge(); else if (state.view === "central-agent") loadCentralAgent(); else if (state.view === "ai-offices") filterAIOffices(); else if (state.view === "messenger") filterMessenger(); else if (state.view === "automation") filterAutomation(); else if (state.view === "ai-providers") filterAIProviders(); else if (state.view === "mcp") filterMCP(); else if (state.view === "admin") filterAdmin(); else render(); });
$("#category-filter").addEventListener("change", (event) => { state.category = event.target.value; render(); });
$("#environment-filter").addEventListener("change", (event) => { state.environment = event.target.value; render(); });
$("#refresh-operations").addEventListener("click", loadOperations);
$("#refresh-integrations").addEventListener("click", () => { state._resourceRows = null; state.resourceOffset = 0; loadIntegrations(); });
$("#refresh-approvals").addEventListener("click", loadApprovals);
$("#refresh-tasks").addEventListener("click", loadTasks);
$("#refresh-workforce").addEventListener("click", loadWorkforce);
$("#refresh-central-agent").addEventListener("click", loadCentralAgent);
$("#refresh-ai-offices").addEventListener("click", loadAIOffices);
$("#refresh-messenger").addEventListener("click", loadMessenger);
$("#refresh-automation").addEventListener("click", loadAutomation);
$("#refresh-ai-providers").addEventListener("click", loadAIProviders);
$("#refresh-mcp").addEventListener("click", loadMCPRegistry);
$("#refresh-admin").addEventListener("click", loadAdmin);
$("#refresh-knowledge").addEventListener("click", loadKnowledge);
$("#knowledge-status-filter").addEventListener("change", loadKnowledge);
$("#task-status-filter").addEventListener("change", renderTasks);
for (const selector of ["#task-priority-filter", "#task-due-filter", "#task-assignment-filter", "#task-workspace-filter"]) $(selector).addEventListener("change", renderTasks);
$("#new-approval-request").addEventListener("click", () => { $("#approval-request-form").reset(); approvalDialog.showModal(); });
$("#approval-request-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const payload=Object.fromEntries(new FormData(event.currentTarget).entries());
  try {
    await api("/api/approvals",{method:"POST",body:JSON.stringify(payload)});
    approvalDialog.close();
    $("#approvals-notice").textContent="Approval request created. No action has been executed.";
    await loadApprovals();
  } catch(error) { $("#approvals-notice").textContent=error.message; }
});
$("#approval-list").addEventListener("click", async (event) => {
  const button=event.target.closest("[data-approval-decision]");
  if (!button) return;
  const decision=button.dataset.approvalDecision;
  const action=button.closest(".integration-row")?.querySelector("strong")?.textContent||"this action";
  if (!confirm((decision==="approved"?"Approve ":"Reject ")+action+"? Approval does not execute the action.")) return;
  button.disabled=true;
  try {
    await api("/api/approvals/"+encodeURIComponent(button.dataset.approvalId)+"/decision",{method:"POST",body:JSON.stringify({decision})});
    $("#approvals-notice").textContent="Approval request "+decision+". No action was executed.";
    await loadApprovals();
  } catch(error) { $("#approvals-notice").textContent=error.message; }
  finally { button.disabled=false; }
});

$("#provider-catalog").addEventListener("click", async (event) => {
  const button=event.target.closest("[data-connect-provider]");
  if (!button) return;
  if (button.dataset.connectProvider === "github") {
    button.disabled = true;
    try {
      const result = await api("/api/github/installations/start", { method: "POST", body: JSON.stringify({}) });
      window.location.assign(result.installation_url);
    } catch (error) {
      showNotice(error.message);
      button.disabled = false;
    }
    return;
  }
  if (!["cloudflare", "supabase", "vercel"].includes(button.dataset.connectProvider)) return;
  $("#cloudflare-connect-form").reset();
  $("#cloudflare-account-field").hidden=true;
  $("#cloudflare-connect-submit").disabled=true;
  $("#cloudflare-connect-status").textContent="Enter a provider access token, then verify it to load accessible accounts.";
  state.pendingProviderToken="";
  state.pendingProviderKey=button.dataset.connectProvider;
  const providerName=state.pendingProviderKey==="supabase"?"Supabase":state.pendingProviderKey==="vercel"?"Vercel":"Cloudflare";
  $("#provider-connect-title").textContent="Connect "+providerName;
  $("#provider-token-label").textContent=providerName+(providerName==="Supabase"?" personal access token":providerName==="Vercel"?" access token":" API token");
  $("#provider-account-label").textContent=providerName==="Supabase"?"Supabase organization":providerName==="Vercel"?"Vercel personal account or team":"Cloudflare account";
  $("#cloudflare-api-token").placeholder="Paste your "+providerName+" access token";
  $("#cloudflare-connect-intro").textContent="Your token is sent directly to the protected Worker, verified with "+providerName+", then encrypted server-side. It is not saved in browser storage.";
  $("#cloudflare-connect-status").textContent="Enter a "+providerName+" token, then verify it to load accessible organizations or accounts.";
  providerDialog.showModal();
});
$("#cloudflare-api-token").addEventListener("input", () => {
  state.pendingProviderToken="";
  $("#cloudflare-connect-submit").disabled=true;
  $("#cloudflare-account-field").hidden=true;
});
$("#cloudflare-verify-token").addEventListener("click", async () => {
  const token=$("#cloudflare-api-token").value.trim();
  const status=$("#cloudflare-connect-status");
  const verifyButton=$("#cloudflare-verify-token");
  verifyButton.disabled=true;
  status.textContent="Verifying token and loading accessible accounts…";
  try {
    const result=await api("/api/provider-connections/verify",{method:"POST",body:JSON.stringify({provider_key:state.pendingProviderKey,token})});
    if (!result.accounts?.length) throw new Error("This token has no accessible "+(state.pendingProviderKey==="supabase"?"Supabase organizations.":state.pendingProviderKey==="vercel"?"Vercel accounts and teams.":"Cloudflare accounts."));
    state.pendingProviderToken=token;
    $("#cloudflare-account").innerHTML=result.accounts.map((account)=>'<option value="'+escapeHtml(account.id)+'">'+escapeHtml(account.name)+' · '+escapeHtml(account.id)+'</option>').join("");
    $("#cloudflare-account-field").hidden=false;
    $("#cloudflare-connect-submit").disabled=false;
    status.textContent="Token verified. Choose the "+(state.pendingProviderKey==="supabase"?"organization":state.pendingProviderKey==="vercel"?"account or team":"account")+" to connect. The token is held only in this page's memory until you connect or close this dialog.";
  } catch(error) {
    state.pendingProviderToken="";
    $("#cloudflare-account-field").hidden=true;
    $("#cloudflare-connect-submit").disabled=true;
    status.textContent=error.message;
  } finally { verifyButton.disabled=false; }
});
$("#cloudflare-connect-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.pendingProviderToken) return;
  const submit=$("#cloudflare-connect-submit");
  submit.disabled=true;
  $("#cloudflare-connect-status").textContent="Saving encrypted provider credentials…";
  try {
    await api("/api/provider-connections",{method:"POST",body:JSON.stringify({provider_key:state.pendingProviderKey,token:state.pendingProviderToken,external_account_id:$("#cloudflare-account").value})});
    state.pendingProviderToken="";
    $("#cloudflare-api-token").value="";
    providerDialog.close();
    showNotice("Provider account connected. Discover its read-only resources from the provider account row.");
    await loadIntegrations();
  } catch(error) {
    $("#cloudflare-connect-status").textContent=error.message;
  } finally { submit.disabled=false; }
});
providerDialog.addEventListener("close", () => {
  state.pendingProviderToken="";
  $("#cloudflare-api-token").value="";
  $("#cloudflare-account").innerHTML="";
  $("#cloudflare-account-field").hidden=true;
  $("#cloudflare-connect-submit").disabled=true;
});
$("#provider-connections").addEventListener("click", async (event) => {
  const disconnectButton=event.target.closest("[data-disconnect-connection]");
  if (disconnectButton) {
    const connectionId=disconnectButton.dataset.disconnectConnection;
    if (!confirm("Disconnect this provider account from XûQ Central Command Center? This removes the locally stored encrypted credential only. It does NOT revoke the token at the provider.")) return;
    disconnectButton.disabled=true;
    try {
      await api("/api/provider-connections/"+encodeURIComponent(connectionId),{method:"DELETE",body:JSON.stringify({})});
      showNotice("Provider disconnected. The local encrypted credential was removed; revoke the token separately with the provider if it should no longer work.");
      await loadIntegrations();
    } catch(error) { showNotice(error.message); }
    finally { disconnectButton.disabled=false; }
    return;
  }
  const checkButton=event.target.closest("[data-check-connection]");
  if (checkButton) {
    const connectionId=checkButton.dataset.checkConnection;
    checkButton.disabled=true;
    try {
      const result=await api("/api/provider-connections/"+encodeURIComponent(connectionId)+"/check",{method:"POST",body:JSON.stringify({})});
      showNotice("Provider connection check: "+result.status.replaceAll("_"," ")+".");
      await loadIntegrations();
    } catch(error) { showNotice(error.message); }
    finally { checkButton.disabled=false; }
    return;
  }
  const button=event.target.closest("[data-discover]");
  if (!button) return;
  const connectionId=button.dataset.connection, resourceType=button.dataset.discover;
  button.disabled=true;
  const original=button.textContent;
  button.textContent="Discovering…";
  try {
    let cursor=null, discovered=0, complete=false, pages=0;
    while (!complete && pages<10) {
      const result=await api("/api/provider-connections/"+encodeURIComponent(connectionId)+"/discover",{method:"POST",body:JSON.stringify({resource_type:resourceType,cursor})});
      discovered+=result.discovered||0; cursor=result.next_cursor; complete=Boolean(result.complete); pages++;
    }
    showNotice((complete?"Cloudflare discovery completed: ":"Cloudflare discovery paused after the page limit; run discovery again to continue: ")+discovered+" "+(resourceType==="worker"?"Workers":"D1 databases")+" found across "+pages+" page(s).");
    await loadIntegrations();
  } catch(error) { showNotice(error.message); }
  finally { button.disabled=false; button.textContent=original; }
});

$("#load-more-resources").addEventListener("click", () => loadIntegrations(true));
$("#kind-filter").addEventListener("change", (event) => { state.kind = event.target.value; render(); });
$("#status-filter").addEventListener("change", (event) => { state.status = event.target.value; render(); });
document.querySelectorAll("[data-view]").forEach((button) => button.addEventListener("click", () => setView(button.dataset.view)));
$("#theme-toggle").addEventListener("click", () => {
  document.body.classList.toggle("light");
  localStorage.setItem("xuq-central-command-center-theme", document.body.classList.contains("light")?"light":"dark");
});
if (readMigratedPreference("theme") === "light") document.body.classList.add("light");
const now = new Date();
$("#year").textContent = now.getFullYear();
$("#today-label").textContent = new Intl.DateTimeFormat(undefined,{weekday:"short",month:"short",day:"numeric"}).format(now).toUpperCase();
$("#hero-date").textContent = new Intl.DateTimeFormat(undefined,{month:"long",year:"numeric"}).format(now).toUpperCase();
const projectDialog = $("#project-dialog"), shortcutDialog = $("#shortcut-dialog"), providerDialog = $("#provider-connect-dialog"), approvalDialog = $("#approval-request-dialog"), taskDialog = $("#task-dialog"), agentDialog = $("#agent-dialog"), orchestrationDialog = $("#orchestration-dialog"), knowledgeDialog = $("#knowledge-dialog");
document.querySelectorAll(".close-dialog").forEach((button) => button.addEventListener("click", () => { projectDialog.close(); shortcutDialog.close(); providerDialog?.close(); approvalDialog?.close(); taskDialog?.close(); agentDialog?.close(); orchestrationDialog?.close(); knowledgeDialog?.close(); }));
const refreshParentOptions = (selected = "", exclude = "") => {
  const select=$("#project-form").elements.parent_id;
  const blocked = new Set(exclude ? [exclude] : []);
  let changed = true;
  while (changed) {
    changed = false;
    for (const item of state.projects) if (item.parent_id && blocked.has(item.parent_id) && !blocked.has(item.id)) { blocked.add(item.id); changed = true; }
  }
  const options = state.projects.filter((item)=>!blocked.has(item.id)).map((item)=>{
    let depth=0, parentId=item.parent_id, visited=new Set([item.id]);
    while(parentId && !visited.has(parentId)) { visited.add(parentId); depth++; parentId=state.projects.find((candidate)=>candidate.id===parentId)?.parent_id || null; }
    return '<option value="'+escapeHtml(item.id)+'">'+('— '.repeat(Math.min(depth,5)))+escapeHtml(item.name)+' ('+escapeHtml(item.kind)+')</option>';
  }).join("");
  select.innerHTML='<option value="">Top-level workspace</option>'+options;
  select.value=selected || "";
};
$("#add-project").addEventListener("click", () => { $("#project-form").reset(); refreshParentOptions(); $("#project-dialog-title").textContent="Add project"; $("#project-form").dataset.mode="create"; delete $("#project-form").dataset.id; projectDialog.showModal(); });
$("#add-mcp-server").addEventListener("click", () => {
  $("#mcp-server-form").elements.name.focus();
  $("#mcp-server-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#mcp-server-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  data.granted_scopes = [...form.elements.granted_scopes.selectedOptions].map((option)=>option.value);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/mcp/servers", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    $("#mcp-notice").textContent = "MCP server metadata registered as unverified. No remote connection was attempted.";
    await loadMCPRegistry();
  } catch (error) { $("#mcp-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#mcp-servers").addEventListener("submit", async (event) => {
  const credentialForm = event.target.closest("[data-mcp-credential]");
  const toolForm = event.target.closest("[data-mcp-tool-form]");
  const form = credentialForm || toolForm;
  if (!form) return;
  event.preventDefault();
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (credentialForm) {
      await api("/api/mcp/servers/"+encodeURIComponent(credentialForm.dataset.mcpCredential)+"/credential", {
        method: "PUT", body: JSON.stringify({ credential: form.elements.credential.value })
      });
      form.reset();
      $("#mcp-notice").textContent = "MCP credential encrypted and stored. External execution remains disabled.";
    } else {
      let inputSchema, outputSchema;
      try {
        inputSchema = JSON.parse(form.elements.input_schema.value);
        outputSchema = form.elements.output_schema.value.trim() ? JSON.parse(form.elements.output_schema.value) : null;
      } catch { $("#mcp-notice").textContent = "Tool input and output schemas must be valid JSON."; return; }
      await api("/api/mcp/servers/"+encodeURIComponent(toolForm.dataset.mcpToolForm)+"/tools", {
        method: "POST", body: JSON.stringify({
          name: form.elements.name.value, description: form.elements.description.value,
          risk_level: form.elements.risk_level.value, input_schema: inputSchema, output_schema: outputSchema
        })
      });
      $("#mcp-notice").textContent = "Tool metadata saved as disabled. No remote tool discovery or execution occurred.";
    }
    await loadMCPRegistry();
  } catch (error) { $("#mcp-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#mcp-servers").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-mcp-trust], [data-mcp-status]");
  if (!select) return;
  const card = select.closest(".mcp-server-card");
  const trust = card.querySelector("[data-mcp-trust]").value;
  const status = card.querySelector("[data-mcp-status]").value;
  select.disabled = true;
  try {
    await api("/api/mcp/servers/"+encodeURIComponent(select.dataset.mcpTrust || select.dataset.mcpStatus)+"/trust", {
      method: "PATCH", body: JSON.stringify({ trust_level: trust, status })
    });
    await loadMCPRegistry();
  } catch (error) { $("#mcp-notice").textContent = error.message; await loadMCPRegistry(); }
  finally { select.disabled = false; }
});
$("#mcp-servers").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-revoke-mcp-credential]");
  if (!button) return;
  if (!window.confirm("Revoke and remove this encrypted MCP credential?")) return;
  button.disabled = true;
  try {
    await api("/api/mcp/servers/"+encodeURIComponent(button.dataset.revokeMcpCredential)+"/credential", { method: "DELETE" });
    $("#mcp-notice").textContent = "MCP credential revoked. Server execution remains disabled.";
    await loadMCPRegistry();
  } catch (error) { $("#mcp-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#mcp-tools").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-preview-mcp-tool]");
  if (!button) return;
  button.disabled = true;
  try {
    const result = await api("/api/mcp/tools/"+encodeURIComponent(button.dataset.previewMcpTool)+"/preview");
    const preview = result.preview;
    $("#mcp-tool-preview").hidden = false;
    $("#mcp-tool-preview").innerHTML = '<strong>Tool schema preview · execution disabled</strong><p>'+escapeHtml(preview.reason)+'</p><pre>'+escapeHtml(preview.tool.input_schema_json)+'</pre>';
  } catch (error) { $("#mcp-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#admin-profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(form).entries());
    await api("/api/admin/profile", { method: "PATCH", body: JSON.stringify(data) });
    $("#admin-notice").textContent = "Account profile saved.";
    await loadAdmin();
  } catch (error) { $("#admin-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#admin-preferences-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = Object.fromEntries(new FormData(form).entries());
    await api("/api/admin/preferences", { method: "PATCH", body: JSON.stringify(data) });
    const theme = data.theme;
    const useLight = theme === "light" || (theme === "system" && window.matchMedia && window.matchMedia("(prefers-color-scheme: light)").matches);
    document.body.classList.toggle("light", Boolean(useLight));
    document.body.classList.toggle("compact", data.density === "compact");
    localStorage.setItem("xuq-central-command-center-theme", theme);
    $("#admin-notice").textContent = "Workspace preferences saved.";
    await loadAdmin();
  } catch (error) { $("#admin-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#admin-notifications-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const data = {
      tasks: form.elements.tasks.checked, approvals: form.elements.approvals.checked,
      security: form.elements.security.checked, automation: form.elements.automation.checked
    };
    await api("/api/admin/notifications", { method: "PATCH", body: JSON.stringify(data) });
    $("#admin-notice").textContent = "In-app notification preferences saved. No email or push delivery was configured.";
    await loadAdmin();
  } catch (error) { $("#admin-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#add-ai-provider").addEventListener("click", () => {
  $("#ai-provider-connection-form").elements.display_name.focus();
  $("#ai-provider-connection-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#ai-provider-connection-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/ai-provider-connections", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    $("#ai-providers-notice").textContent = "Provider connection metadata saved as unverified. No provider request was sent.";
    await loadAIProviders();
  } catch (error) { $("#ai-providers-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-provider-connections").addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-ai-provider-credential]");
  if (!form) return;
  event.preventDefault();
  const credential = form.elements.credential.value;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/ai-provider-connections/"+encodeURIComponent(form.dataset.aiProviderCredential)+"/credential", {
      method: "PUT", body: JSON.stringify({ credential })
    });
    form.reset();
    $("#ai-providers-notice").textContent = "Credential encrypted and stored. Paid AI and model execution remain disabled.";
    await loadAIProviders();
  } catch (error) { $("#ai-providers-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-provider-connections").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-revoke-ai-provider-credential]");
  if (!button) return;
  if (!window.confirm("Revoke and remove this encrypted provider credential?")) return;
  button.disabled = true;
  try {
    await api("/api/ai-provider-connections/"+encodeURIComponent(button.dataset.revokeAiProviderCredential)+"/credential", { method: "DELETE" });
    $("#ai-providers-notice").textContent = "Encrypted credential revoked. Model execution remains disabled.";
    await loadAIProviders();
  } catch (error) { $("#ai-providers-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-model-profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  data.capabilities = [...form.elements.capabilities.selectedOptions].map((option)=>option.value);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/ai-model-profiles", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    $("#ai-providers-notice").textContent = "Non-executable model profile saved.";
    await loadAIProviders();
  } catch (error) { $("#ai-providers-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-routing-profile-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  data.fallback_profile_ids = [...form.elements.fallback_profile_ids.selectedOptions].map((option)=>option.value);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/ai-routing-profiles", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    $("#ai-providers-notice").textContent = "Disabled routing profile saved. No model request was made.";
    await loadAIProviders();
  } catch (error) { $("#ai-providers-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-routing-profiles").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-preview-ai-route]");
  if (!button) return;
  button.disabled = true;
  try {
    const result = await api("/api/ai-routing-profiles/"+encodeURIComponent(button.dataset.previewAiRoute)+"/preview");
    const preview = result.preview;
    $("#ai-routing-preview").hidden = false;
    $("#ai-routing-preview").innerHTML = '<strong>Routing preview · execution disabled</strong><p>'+escapeHtml(preview.reason)+'</p>'+preview.candidates.map((item)=>'<div class="ai-model-profile-card"><strong>'+escapeHtml(item.provider_name)+' · '+escapeHtml(item.display_name)+'</strong><small>'+escapeHtml(item.model_key)+' · '+escapeHtml(item.status)+' · '+escapeHtml(item.provider_status)+'</small></div>').join("");
  } catch (error) { $("#ai-providers-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#add-automation").addEventListener("click", () => {
  $("#automation-form").elements.name.focus();
  $("#automation-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#automation-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  let steps;
  try { steps = JSON.parse(data.steps_json); }
  catch { $("#automation-notice").textContent = "Workflow steps must be valid JSON."; return; }
  if (!Array.isArray(steps)) { $("#automation-notice").textContent = "Workflow steps must be a JSON array."; return; }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/automations", { method: "POST", body: JSON.stringify({ name: data.name, description: data.description, steps }) });
    form.reset();
    $("#automation-notice").textContent = "Workflow version 1 saved. No step or trigger was executed.";
    await loadAutomation();
  } catch (error) { $("#automation-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#automation-workflows").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-automation-status]");
  if (!select) return;
  select.disabled = true;
  try {
    await api("/api/automations/"+encodeURIComponent(select.dataset.automationStatus), {
      method: "PATCH", body: JSON.stringify({ status: select.value })
    });
    await loadAutomation();
  } catch (error) { $("#automation-notice").textContent = error.message; await loadAutomation(); }
  finally { select.disabled = false; }
});
$("#automation-workflows").addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-automation-version-form]");
  if (!form) return;
  event.preventDefault();
  let steps;
  try { steps = JSON.parse(form.elements.steps_json.value); }
  catch { $("#automation-notice").textContent = "Version steps must be valid JSON."; return; }
  if (!Array.isArray(steps)) { $("#automation-notice").textContent = "Version steps must be a JSON array."; return; }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/automations/"+encodeURIComponent(form.dataset.automationVersionForm)+"/versions", {
      method: "POST", body: JSON.stringify({ steps })
    });
    $("#automation-notice").textContent = "Immutable workflow version created. Existing run plans remain unchanged.";
    await loadAutomation();
  } catch (error) { $("#automation-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#automation-workflows").addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-automation-trigger-form]");
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  let config;
  try { config = JSON.parse(data.config_json); }
  catch { $("#automation-notice").textContent = "Trigger configuration must be valid JSON."; return; }
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/automations/"+encodeURIComponent(form.dataset.automationTriggerForm)+"/triggers", {
      method: "POST", body: JSON.stringify({ trigger_type: data.trigger_type, config })
    });
    $("#automation-notice").textContent = "Disabled trigger metadata saved. Scheduling and event execution remain off.";
    await loadAutomation();
  } catch (error) { $("#automation-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#automation-workflows").addEventListener("click", async (event) => {
  const plan = event.target.closest("[data-plan-automation]");
  const inspect = event.target.closest("[data-inspect-automation-run]");
  const cancel = event.target.closest("[data-cancel-automation-run]");
  const button = plan || inspect || cancel;
  if (!button) return;
  button.disabled = true;
  try {
    if (plan) {
      await api("/api/automations/"+encodeURIComponent(plan.dataset.planAutomation)+"/runs", {
        method: "POST", body: JSON.stringify({ idempotency_key: crypto.randomUUID() })
      });
      $("#automation-notice").textContent = "Dry-run plan recorded. No workflow step was executed.";
      await loadAutomation();
    } else if (inspect) {
      const panel = inspect.closest(".automation-run")?.querySelector("[data-automation-run-steps]");
      if (!panel) return;
      if (!panel.hidden) { panel.hidden = true; return; }
      const result = await api("/api/automation-runs/"+encodeURIComponent(inspect.dataset.inspectAutomationRun)+"/steps");
      panel.innerHTML = (result.steps || []).map((step)=>'<div class="automation-step"><span>'+escapeHtml(step.step_number)+'</span><div><strong>'+escapeHtml(step.action_type)+'</strong><small>'+escapeHtml(step.risk_level)+' · '+escapeHtml(step.timeout_ms)+' ms · '+escapeHtml(step.retry_limit)+' retries</small></div><span class="integration-state '+(step.status==="planned"?"state-connected":"state-blocked")+'">'+escapeHtml(step.status.toUpperCase())+'</span></div>').join("");
      panel.hidden = false;
    } else if (cancel) {
      await api("/api/automation-runs/"+encodeURIComponent(cancel.dataset.cancelAutomationRun)+"/cancel", { method: "POST", body: "{}" });
      await loadAutomation();
    }
  } catch (error) { $("#automation-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#add-conversation").addEventListener("click", () => {
  $("#messenger-create-form").elements.title.focus();
  $("#messenger-create-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#messenger-create-form").elements.context_type.addEventListener("change", populateMessengerContextOptions);
$("#messenger-create-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const agentIds = [...form.elements.agent_ids.selectedOptions].map((option)=>option.value);
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await api("/api/conversations", {
      method: "POST",
      body: JSON.stringify({ title: data.title, context_type: data.context_type || null, context_id: data.context_id || null, agent_ids: agentIds })
    });
    form.reset();
    populateMessengerContextOptions();
    state.selectedConversationId = result.conversation.id;
    $("#messenger-notice").textContent = "Conversation created. Agent participants are references only; no agent was activated.";
    await loadMessenger();
  } catch (error) { $("#messenger-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#conversation-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-open-conversation]");
  if (!button) return;
  try { await openMessengerConversation(button.dataset.openConversation); filterMessenger(); }
  catch (error) { $("#messenger-notice").textContent = error.message; }
});
$("#messenger-message-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  if (!state.selectedConversationId) return;
  const form = event.currentTarget;
  const body = form.elements.body.value;
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/conversations/"+encodeURIComponent(state.selectedConversationId)+"/messages", {
      method: "POST", body: JSON.stringify({ body })
    });
    form.reset();
    await loadMessenger();
  } catch (error) { $("#messenger-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#messenger-archive").addEventListener("click", async () => {
  if (!state.activeConversation) return;
  const nextStatus = state.activeConversation.status === "archived" ? "active" : "archived";
  try {
    await api("/api/conversations/"+encodeURIComponent(state.activeConversation.id), {
      method: "PATCH", body: JSON.stringify({ status: nextStatus })
    });
    await loadMessenger();
  } catch (error) { $("#messenger-notice").textContent = error.message; }
});
$("#add-ai-office").addEventListener("click", () => {
  $("#ai-office-form").elements.name.focus();
  $("#ai-office-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#ai-office-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/ai-offices", { method: "POST", body: JSON.stringify(data) });
    form.reset();
    $("#ai-offices-notice").textContent = "AI Office created in manual coordination mode.";
    await loadAIOffices();
  } catch (error) { $("#ai-offices-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-office-handoff-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    await api("/api/ai-office-handoffs", { method: "POST", body: JSON.stringify(data) });
    form.elements.notes.value = "";
    $("#ai-offices-notice").textContent = "Handoff proposed. The task remains in the Task Engine; no agent was dispatched.";
    await loadAIOffices();
  } catch (error) { $("#ai-offices-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-offices-list").addEventListener("submit", async (event) => {
  const memberForm = event.target.closest("[data-office-member-form]");
  const resourceForm = event.target.closest("[data-office-resource-form]");
  const form = memberForm || resourceForm;
  if (!form) return;
  event.preventDefault();
  const data = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    if (memberForm) {
      await api("/api/ai-offices/" + encodeURIComponent(memberForm.dataset.officeMemberForm) + "/members", {
        method: "POST", body: JSON.stringify({ agent_id: data.agent_id, membership_role: data.membership_role })
      });
      $("#ai-offices-notice").textContent = "Office membership invitation recorded. It does not activate or execute the agent.";
    } else {
      await api("/api/ai-offices/" + encodeURIComponent(resourceForm.dataset.officeResourceForm) + "/resources", {
        method: "POST", body: JSON.stringify({ resource_type: data.resource_type, resource_id: data.resource_id })
      });
      $("#ai-offices-notice").textContent = "Canonical resource linked to the office.";
    }
    await loadAIOffices();
  } catch (error) { $("#ai-offices-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-offices-list").addEventListener("change", async (event) => {
  const status = event.target.closest("[data-ai-office-status]");
  if (!status) return;
  status.disabled = true;
  try {
    await api("/api/ai-offices/" + encodeURIComponent(status.dataset.aiOfficeStatus), {
      method: "PATCH", body: JSON.stringify({ status: status.value })
    });
    await loadAIOffices();
  } catch (error) { $("#ai-offices-notice").textContent = error.message; await loadAIOffices(); }
  finally { status.disabled = false; }
});
$("#ai-offices-list").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-office-member-status]");
  if (!button) return;
  button.disabled = true;
  try {
    await api("/api/ai-office-memberships/" + encodeURIComponent(button.dataset.membershipId), {
      method: "PATCH", body: JSON.stringify({ status: button.dataset.officeMemberStatus })
    });
    await loadAIOffices();
  } catch (error) { $("#ai-offices-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#ai-office-handoffs").addEventListener("click", async (event) => {
  const button = event.target.closest("[data-save-office-handoff]");
  if (!button) return;
  const row = button.closest(".integration-row");
  const select = row?.querySelector('[data-office-handoff-status="'+CSS.escape(button.dataset.saveOfficeHandoff)+'"]');
  if (!select) return;
  button.disabled = true;
  try {
    await api("/api/ai-office-handoffs/" + encodeURIComponent(button.dataset.saveOfficeHandoff), {
      method: "PATCH", body: JSON.stringify({ status: select.value })
    });
    await loadAIOffices();
  } catch (error) { $("#ai-offices-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#add-central-agent-intake").addEventListener("click", () => {
  $("#central-agent-intake-form").elements.title.focus();
  $("#central-agent-intake-form").scrollIntoView({ behavior: "smooth", block: "center" });
});
$("#central-agent-intake-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const button = form.querySelector('button[type="submit"]');
  button.disabled = true;
  try {
    const result = await api("/api/central-agent/intakes", {
      method: "POST",
      body: JSON.stringify({
        title: data.title, request_text: data.request_text, priority: data.priority,
        idempotency_key: crypto.randomUUID()
      })
    });
    form.reset();
    $("#central-agent-notice").textContent = "Task intake accepted and linked to Task Engine: " + (result.intake?.task_title || data.title);
    await loadCentralAgent();
  } catch (error) { $("#central-agent-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#add-knowledge").addEventListener("click", () => openKnowledgeEditor());
$("#knowledge-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const payload = {
    title: data.title, description: data.description, content: data.content,
    source_type: data.source_type, source_url: data.source_url || null,
    tags: String(data.tags || "").split(",").map((tag) => tag.trim()).filter(Boolean)
  };
  try {
    if (form.dataset.mode === "edit") await api("/api/knowledge/" + encodeURIComponent(form.dataset.id), { method: "PATCH", body: JSON.stringify(payload) });
    else await api("/api/knowledge", { method: "POST", body: JSON.stringify(payload) });
    knowledgeDialog.close();
    form.reset();
    await loadKnowledge();
  } catch (error) { $("#knowledge-notice").textContent = error.message; }
});
$("#knowledge-list").addEventListener("click", async (event) => {
  const edit = event.target.closest("[data-knowledge-edit]");
  if (edit) { await openKnowledgeEditor(edit.dataset.knowledgeEdit); return; }
  const versions = event.target.closest("[data-knowledge-versions]");
  if (!versions) return;
  const documentId = versions.dataset.knowledgeVersions;
  const panel = $("#knowledge-list").querySelector('[data-knowledge-panel="'+CSS.escape(documentId)+'"]');
  if (!panel) return;
  if (!panel.hidden) { panel.hidden = true; return; }
  panel.hidden = false;
  panel.innerHTML = '<div class="loading">Loading version history…</div>';
  try {
    const result = await api("/api/knowledge/" + encodeURIComponent(documentId) + "/versions");
    panel.innerHTML = result.versions?.length ? result.versions.map((version) =>
      '<details class="knowledge-version"><summary>Version '+escapeHtml(version.version_number)+' · '+escapeHtml(version.title)+' · '+escapeHtml(version.created_at)+'</summary><p>'+escapeHtml(version.description || "")+'</p><pre>'+escapeHtml(version.content || "")+'</pre></details>'
    ).join("") : '<div class="integration-empty">No versions are available.</div>';
  } catch (error) { panel.textContent = error.message; }
});
$("#knowledge-list").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-knowledge-status]");
  if (!select) return;
  select.disabled = true;
  try {
    await api("/api/knowledge/" + encodeURIComponent(select.dataset.knowledgeStatus), {
      method: "PATCH", body: JSON.stringify({ status: select.value })
    });
    await loadKnowledge();
  } catch (error) { $("#knowledge-notice").textContent = error.message; await loadKnowledge(); }
  finally { select.disabled = false; }
});
$("#refresh-orchestrator").addEventListener("click", loadOrchestrator);
$("#capture-analytics-snapshot").addEventListener("click", async () => {
  const button = $("#capture-analytics-snapshot");
  button.disabled = true;
  try {
    await api("/api/analytics/snapshots", { method: "POST", body: "{}" });
    await loadAnalytics();
    $("#analytics-notice").textContent = "Immutable analytics snapshot captured.";
  } catch (error) { $("#analytics-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#refresh-analytics").addEventListener("click", loadAnalytics);
$("#evaluate-monitoring").addEventListener("click", async () => {
  const button = $("#evaluate-monitoring");
  button.disabled = true;
  try {
    const result = await api("/api/monitoring/evaluate", { method: "POST", body: "{}" });
    state.monitoring = result.monitoring;
    renderMonitoringIncidents(result.incidents || []);
    await loadMonitoring();
    $("#monitoring-notice").textContent = "Health evaluation recorded. Active incidents were updated and resolved signals were closed.";
  } catch (error) { $("#monitoring-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#monitoring-incidents").addEventListener("click", async (event) => {
  const statusButton = event.target.closest("[data-incident-status]");
  const historyButton = event.target.closest("[data-incident-events]");
  if (statusButton) {
    statusButton.disabled = true;
    try {
      await api("/api/monitoring/incidents/" + encodeURIComponent(statusButton.dataset.incidentId), {
        method: "PATCH", body: JSON.stringify({ status: statusButton.dataset.incidentStatus })
      });
      await loadMonitoring();
    } catch (error) { $("#monitoring-notice").textContent = error.message; await loadMonitoring(); }
    return;
  }
  if (historyButton) {
    const target = $("#incident-events-" + CSS.escape(historyButton.dataset.incidentEvents));
    if (!target.hidden) { target.hidden = true; return; }
    historyButton.disabled = true;
    try {
      const result = await api("/api/monitoring/incidents/" + encodeURIComponent(historyButton.dataset.incidentEvents) + "/events");
      target.innerHTML = (result.events || []).map((item) =>
        '<div><strong>'+escapeHtml(item.event_type.replaceAll("."," "))+'</strong><small>'+escapeHtml(new Date(item.created_at+"Z").toLocaleString())+'</small><p>'+escapeHtml(JSON.stringify(item.details || {}))+'</p></div>'
      ).join("") || '<p class="field-help">No incident events.</p>';
      target.hidden = false;
    } catch (error) { $("#monitoring-notice").textContent = error.message; }
    finally { historyButton.disabled = false; }
  }
});
$("#refresh-monitoring").addEventListener("click", loadMonitoring);
$("#add-orchestration-plan").addEventListener("click", async () => {
  await loadOrchestrator();
  $("#orchestration-form").reset();
  state.orchestrationTaskOrder = [];
  renderOrchestrationTaskPicker();
  orchestrationDialog.showModal();
});
$("#orchestration-task-picker").addEventListener("change", (event) => {
  const input = event.target.closest("[data-orchestration-task]");
  if (!input) return;
  const id = input.dataset.orchestrationTask;
  if (input.checked && !state.orchestrationTaskOrder.includes(id)) state.orchestrationTaskOrder.push(id);
  if (!input.checked) state.orchestrationTaskOrder = state.orchestrationTaskOrder.filter((value) => value !== id);
  renderOrchestrationTaskPicker();
});
$("#orchestration-selected-tasks").addEventListener("click", (event) => {
  const move = event.target.closest("[data-move-orchestration-task]");
  const remove = event.target.closest("[data-remove-orchestration-task]");
  if (remove) state.orchestrationTaskOrder = state.orchestrationTaskOrder.filter((id) => id !== remove.dataset.removeOrchestrationTask);
  if (move) {
    const index = state.orchestrationTaskOrder.indexOf(move.dataset.moveOrchestrationTask);
    const target = index + Number(move.dataset.direction);
    if (index >= 0 && target >= 0 && target < state.orchestrationTaskOrder.length) {
      [state.orchestrationTaskOrder[index], state.orchestrationTaskOrder[target]] = [state.orchestrationTaskOrder[target], state.orchestrationTaskOrder[index]];
    }
  }
  renderOrchestrationTaskPicker();
});
$("#orchestration-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const payload = Object.fromEntries(new FormData(form).entries());
  const taskIds = [...state.orchestrationTaskOrder];
  try {
    await api("/api/orchestration-plans", { method: "POST", body: JSON.stringify({
      title: payload.title, description: payload.description, task_ids: taskIds
    })});
    orchestrationDialog.close();
    form.reset();
    state.orchestrationTaskOrder = [];
    await loadOrchestrator();
  } catch (error) { $("#orchestrator-notice").textContent = error.message; }
});
$("#orchestration-plans").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-orchestration-status]");
  if (!select) return;
  select.disabled = true;
  try {
    await api("/api/orchestration-plans/" + encodeURIComponent(select.dataset.orchestrationStatus), {
      method: "PATCH", body: JSON.stringify({ status: select.value })
    });
    await loadOrchestrator();
  } catch (error) { $("#orchestrator-notice").textContent = error.message; await loadOrchestrator(); }
  finally { select.disabled = false; }
});
$("#add-agent").addEventListener("click", () => {
  $("#agent-form").reset();
  agentDialog.showModal();
});
$("#agent-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const data = Object.fromEntries(new FormData(event.currentTarget).entries());
  const capabilities = String(data.capabilities || "").split(",").map((item) => item.trim()).filter(Boolean);
  try {
    await api("/api/agents", { method: "POST", body: JSON.stringify({
      display_name: data.display_name, role: data.role, description: data.description,
      agent_type: data.agent_type, operating_mode: data.operating_mode,
      provider_key: data.provider_key || null, model_key: data.model_key || null, capabilities
    })});
    agentDialog.close();
    event.currentTarget.reset();
    await loadWorkforce();
  } catch (error) { $("#workforce-notice").textContent = error.message; }
});
$("#agent-directory").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-agent-status]");
  if (!select) return;
  select.disabled = true;
  try {
    await api("/api/agents/" + encodeURIComponent(select.dataset.agentStatus), {
      method: "PATCH", body: JSON.stringify({ status: select.value })
    });
    await loadWorkforce();
  } catch (error) { $("#workforce-notice").textContent = error.message; await loadWorkforce(); }
  finally { select.disabled = false; }
});
$("#agent-assignments").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-assignment-status]");
  if (!select) return;
  select.disabled = true;
  try {
    await api("/api/agent-assignments/" + encodeURIComponent(select.dataset.assignmentStatus), {
      method: "PATCH", body: JSON.stringify({ status: select.value })
    });
    await loadWorkforce();
  } catch (error) { $("#workforce-notice").textContent = error.message; await loadWorkforce(); }
  finally { select.disabled = false; }
});
$("#add-task").addEventListener("click", () => {
  $("#task-form").reset();
  $("#task-workspace").innerHTML = '<option value="">Unassigned workspace</option>' + state.projects.map((item) => '<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.name)+'</option>').join("");
  taskDialog.showModal();
});
$("#task-form").addEventListener("submit", async (event) => {
  event.preventDefault();
  const form = event.currentTarget;
  const data = Object.fromEntries(new FormData(form).entries());
  const dueAt = data.due_at ? new Date(data.due_at + "T00:00:00").toISOString() : null;
  try {
    await api("/api/tasks", { method: "POST", body: JSON.stringify({
      title: data.title, description: data.description, priority: data.priority,
      workspace_id: data.workspace_id || null, due_at: dueAt
    })});
    taskDialog.close();
    form.reset();
    await loadTasks();
  } catch (error) { $("#tasks-notice").textContent = error.message; }
});
$("#task-list").addEventListener("change", async (event) => {
  const select = event.target.closest("[data-task-status]");
  if (!select) return;
  const taskId = select.dataset.taskStatus;
  const previous = state.tasks.find((item) => item.id === taskId)?.status;
  select.disabled = true;
  try {
    await api("/api/tasks/" + encodeURIComponent(taskId), { method: "PATCH", body: JSON.stringify({ status: select.value }) });
    await loadTasks();
  } catch (error) {
    $("#tasks-notice").textContent = error.message;
    if (previous) select.value = previous;
  } finally { select.disabled = false; }
});

const showTaskComments = async (taskId, panel) => {
  panel.dataset.panelType = "comments";
  panel.hidden = false;
  panel.innerHTML = '<div class="loading">Loading task comments…</div>';
  try {
    const result = await api("/api/tasks/" + encodeURIComponent(taskId) + "/comments");
    const comments = result.comments || [];
    panel.innerHTML = '<div class="task-comments">'+(comments.length ? comments.map((item) =>
      '<article class="task-comment"><p>'+escapeHtml(item.body)+'</p><small>'+escapeHtml(new Date(item.created_at).toLocaleString())+'</small></article>'
    ).join("") : '<div class="integration-empty">No comments yet.</div>')+'</div><form class="task-comment-form" data-task-comment-form="'+escapeHtml(taskId)+'"><label class="sr-only" for="task-comment-'+escapeHtml(taskId)+'">Add a comment</label><textarea id="task-comment-'+escapeHtml(taskId)+'" name="body" maxlength="2000" rows="2" required placeholder="Add an update or context…"></textarea><button class="mini-button" type="submit">Add comment</button></form>';
  } catch (error) { panel.textContent = error.message; }
};
const TASK_RUN_NEXT_STATUSES = {
  queued: ["queued", "running", "cancelled"],
  running: ["running", "succeeded", "failed", "cancelled"],
  succeeded: ["succeeded"],
  failed: ["failed"],
  cancelled: ["cancelled"]
};
const showTaskRuns = async (taskId, panel) => {
  panel.hidden = false;
  panel.dataset.panelType = "runs";
  panel.innerHTML = '<div class="loading">Loading run history…</div>';
  try {
    const result = await api("/api/tasks/" + encodeURIComponent(taskId) + "/runs");
    const runs = result.runs || [];
    panel.innerHTML = '<div class="task-run-heading"><strong>Manual run records</strong><button class="mini-button" type="button" data-create-manual-run="'+escapeHtml(taskId)+'">＋ Record manual run</button></div>' +
      (runs.length ? runs.map((run) => {
        const options = (TASK_RUN_NEXT_STATUSES[run.status] || [run.status]).map((value) =>
          '<option value="'+value+'" '+(value===run.status?"selected":"")+'>'+escapeHtml(value.toUpperCase())+'</option>'
        ).join("");
        return '<div class="task-run-row"><div><strong>'+escapeHtml(run.status.toUpperCase())+'</strong><small>'+escapeHtml(run.execution_mode)+' · '+escapeHtml(run.created_at)+'</small>'+(run.result_summary?'<small>'+escapeHtml(run.result_summary)+'</small>':'')+'</div><label><span>STATUS</span><select data-run-status="'+escapeHtml(run.id)+'">'+options+'</select></label><button class="mini-button" type="button" data-save-run-status="'+escapeHtml(run.id)+'">Update</button></div>';
      }).join("") : '<div class="integration-empty">No run records yet. Recording a manual run does not execute an agent, automation, or external service.</div>');
  } catch (error) { panel.textContent = error.message; }
};
const showTaskAssignment = (taskId, panel) => {
  panel.hidden = false;
  const assignment = state.agentAssignments.find((item) => item.task_id === taskId && ["proposed","accepted"].includes(item.status));
  if (assignment) {
    const options = (ASSIGNMENT_NEXT_STATUSES[assignment.status] || [assignment.status]).map((value) =>
      '<option value="'+value+'" '+(value===assignment.status?"selected":"")+'>'+escapeHtml(value.toUpperCase())+'</option>'
    ).join("");
    panel.dataset.panelType = "assignment";
    panel.innerHTML = '<div class="task-event"><strong>'+escapeHtml(assignment.agent_name || "Assigned agent")+'</strong><small>'+escapeHtml(assignment.status.toUpperCase())+'</small></div><div class="task-dependency-add"><select data-task-assignment-status>'+options+'</select><button class="mini-button" type="button" data-save-task-assignment="'+escapeHtml(assignment.id)+'">Update assignment</button></div>';
    return;
  }
  const available = state.agents.filter((agent) => agent.status === "available");
  panel.dataset.panelType = "assignment";
  panel.innerHTML = available.length
    ? '<div class="task-dependency-add"><select data-task-agent-select><option value="">Choose an available agent</option>'+available.map((agent)=>'<option value="'+escapeHtml(agent.id)+'">'+escapeHtml(agent.display_name)+' · '+escapeHtml(agent.role)+'</option>').join("")+'</select><button class="mini-button" type="button" data-create-task-assignment="'+escapeHtml(taskId)+'">Propose assignment</button></div>'
    : '<div class="integration-empty">No available agent profiles. Register and mark an agent available in AI Workforce first. No agent will execute automatically.</div>';
};
const showTaskDependencies = async (taskId, panel) => {
  panel.hidden = false;
  panel.innerHTML = '<div class="loading">Loading task dependencies…</div>';
  try {
    const result = await api("/api/tasks/" + encodeURIComponent(taskId) + "/dependencies");
    const dependencies = result.dependencies || [];
    const existing = new Set(dependencies.map((item) => item.id));
    const candidates = state.tasks.filter((item) => item.id !== taskId && !existing.has(item.id));
    panel.innerHTML = '<div class="task-dependency-list">'+(dependencies.length?dependencies.map((item)=>'<div class="task-event"><strong>'+escapeHtml(item.title)+'</strong><small>'+escapeHtml(TASK_STATUS_LABELS[item.status]||item.status)+'</small></div>').join(""):'<div class="integration-empty">No blocking dependencies yet.</div>')+'</div>'+(candidates.length?'<div class="task-dependency-add"><select data-task-dependency-select><option value="">Choose a task that must finish first</option>'+candidates.map((item)=>'<option value="'+escapeHtml(item.id)+'">'+escapeHtml(item.title)+'</option>').join("")+'</select><button class="mini-button" type="button" data-add-dependency="'+escapeHtml(taskId)+'">Add dependency</button></div>':'');
  } catch (error) { panel.textContent = error.message; }
};
$("#task-list").addEventListener("click", async (event) => {
  const createManualRun = event.target.closest("[data-create-manual-run]");
  if (createManualRun) {
    createManualRun.disabled = true;
    try {
      await api("/api/tasks/" + encodeURIComponent(createManualRun.dataset.createManualRun) + "/runs", {
        method: "POST", body: JSON.stringify({ execution_mode: "manual" })
      });
      const panel = taskPanelFor(createManualRun.dataset.createManualRun);
      if (panel) await showTaskRuns(createManualRun.dataset.createManualRun, panel);
    } catch (error) { $("#tasks-notice").textContent = error.message; }
    finally { createManualRun.disabled = false; }
    return;
  }
  const saveRunStatus = event.target.closest("[data-save-run-status]");
  if (saveRunStatus) {
    const panel = saveRunStatus.closest("[data-task-event-panel]");
    const select = panel?.querySelector('[data-run-status="'+CSS.escape(saveRunStatus.dataset.saveRunStatus)+'"]');
    if (!select?.value) return;
    saveRunStatus.disabled = true;
    try {
      await api("/api/task-runs/" + encodeURIComponent(saveRunStatus.dataset.saveRunStatus), {
        method: "PATCH", body: JSON.stringify({ status: select.value })
      });
      const taskCard = saveRunStatus.closest("[data-task-id]");
      if (taskCard) await showTaskRuns(taskCard.dataset.taskId, panel);
    } catch (error) { $("#tasks-notice").textContent = error.message; }
    finally { saveRunStatus.disabled = false; }
    return;
  }
  const runButton = event.target.closest("[data-task-runs]");
  if (runButton) {
    const taskId = runButton.dataset.taskRuns;
    const panel = taskPanelFor(taskId);
    if (!panel) return;
    if (!panel.hidden && panel.dataset.panelType === "runs") { panel.hidden = true; return; }
    await showTaskRuns(taskId, panel);
    return;
  }
  const createAssignment = event.target.closest("[data-create-task-assignment]");
  if (createAssignment) {
    const taskId = createAssignment.dataset.createTaskAssignment;
    const panel = taskPanelFor(taskId);
    const select = panel?.querySelector("[data-task-agent-select]");
    if (!select?.value) { $("#tasks-notice").textContent = "Choose an available agent first."; return; }
    createAssignment.disabled = true;
    try {
      await api("/api/tasks/" + encodeURIComponent(taskId) + "/assignment", {
        method: "POST", body: JSON.stringify({ agent_id: select.value })
      });
      $("#tasks-notice").textContent = "Assignment proposed. No agent execution was started.";
      await loadTasks();
    } catch (error) { $("#tasks-notice").textContent = error.message; }
    finally { createAssignment.disabled = false; }
    return;
  }
  const saveAssignment = event.target.closest("[data-save-task-assignment]");
  if (saveAssignment) {
    const panel = saveAssignment.closest("[data-task-event-panel]");
    const select = panel?.querySelector("[data-task-assignment-status]");
    if (!select?.value) return;
    saveAssignment.disabled = true;
    try {
      await api("/api/agent-assignments/" + encodeURIComponent(saveAssignment.dataset.saveTaskAssignment), {
        method: "PATCH", body: JSON.stringify({ status: select.value })
      });
      $("#tasks-notice").textContent = "Assignment status updated. No agent execution was started.";
      await loadTasks();
    } catch (error) { $("#tasks-notice").textContent = error.message; }
    finally { saveAssignment.disabled = false; }
    return;
  }
  const assignmentButton = event.target.closest("[data-task-assignment]");
  if (assignmentButton) {
    const taskId = assignmentButton.dataset.taskAssignment;
    const panel = taskPanelFor(taskId);
    if (!panel) return;
    if (!panel.hidden && panel.dataset.panelType === "assignment") { panel.hidden = true; return; }
    showTaskAssignment(taskId, panel);
    return;
  }
  const dependencyAdd = event.target.closest("[data-add-dependency]");
  if (dependencyAdd) {
    const taskId = dependencyAdd.dataset.addDependency;
    const panel = taskPanelFor(taskId);
    const select = panel?.querySelector("[data-task-dependency-select]");
    if (!select?.value) { $("#tasks-notice").textContent = "Choose a task dependency first."; return; }
    dependencyAdd.disabled = true;
    try {
      await api("/api/tasks/" + encodeURIComponent(taskId) + "/dependencies", {
        method: "POST", body: JSON.stringify({ depends_on_task_id: select.value })
      });
      $("#tasks-notice").textContent = "Task dependency added.";
      await showTaskDependencies(taskId, panel);
    } catch (error) { $("#tasks-notice").textContent = error.message; }
    finally { dependencyAdd.disabled = false; }
    return;
  }
  const dependencyButton = event.target.closest("[data-task-dependencies]");
  if (dependencyButton) {
    const taskId = dependencyButton.dataset.taskDependencies;
    const panel = taskPanelFor(taskId);
    if (!panel) return;
    if (!panel.hidden && panel.dataset.panelType === "dependencies") { panel.hidden = true; return; }
    panel.dataset.panelType = "dependencies";
    await showTaskDependencies(taskId, panel);
    return;
  }
  const commentButton = event.target.closest("[data-task-comments]");
  if (commentButton) {
    const panel = taskPanelFor(commentButton.dataset.taskComments);
    if (!panel) return;
    if (!panel.hidden && panel.dataset.panelType === "comments") { panel.hidden = true; return; }
    await showTaskComments(commentButton.dataset.taskComments, panel);
    return;
  }
  const saveTemplate = event.target.closest("[data-save-task-template]");
  if (saveTemplate) {
    const task = state.tasks.find((item) => item.id === saveTemplate.dataset.saveTaskTemplate);
    if (!task) return;
    saveTemplate.disabled = true;
    try {
      const dueOffset = window.prompt("Due-date offset in days (0–365). Leave blank for no due date:", "");
      if (dueOffset === null) return;
      const offset = dueOffset.trim() === "" ? null : Number(dueOffset);
      if (offset !== null && (!Number.isInteger(offset) || offset < 0 || offset > 365)) {
        $("#tasks-notice").textContent = "Enter a whole number from 0 to 365, or leave the field blank.";
        return;
      }
      await api("/api/task-templates", { method: "POST", body: JSON.stringify({ task_id: task.id, due_offset_days: offset }) });
      $("#tasks-notice").textContent = "Task template saved.";
      await loadTasks();
    } catch (error) { $("#tasks-notice").textContent = error.message; }
    finally { saveTemplate.disabled = false; }
    return;
  }
  const activityButton = event.target.closest("[data-task-events]");
  if (!activityButton) return;
  const taskId = activityButton.dataset.taskEvents;
  const panel = taskPanelFor(taskId);
  if (!panel) return;
  if (!panel.hidden && panel.dataset.panelType === "activity") { panel.hidden = true; return; }
  panel.dataset.panelType = "activity";
  panel.hidden = false;
  panel.innerHTML = '<div class="loading">Loading task activity…</div>';
  try {
    const result = await api("/api/tasks/" + encodeURIComponent(taskId) + "/events");
    panel.innerHTML = result.events?.length ? result.events.map((item) =>
      '<div class="task-event"><strong>'+escapeHtml(item.event_type)+'</strong><small>'+escapeHtml(item.created_at)+'</small></div>'
    ).join("") : '<div class="integration-empty">No task activity recorded.</div>';
  } catch (error) { panel.textContent = error.message; }
});

$("#task-list").addEventListener("submit", async (event) => {
  const form = event.target.closest("[data-task-comment-form]");
  if (!form) return;
  event.preventDefault();
  const taskId = form.dataset.taskCommentForm;
  const body = new FormData(form).get("body");
  const button = form.querySelector("button[type=submit]");
  button.disabled = true;
  try {
    await api("/api/tasks/" + encodeURIComponent(taskId) + "/comments", { method: "POST", body: JSON.stringify({ body }) });
    const panel = taskPanelFor(taskId);
    if (panel) await showTaskComments(taskId, panel);
    $("#tasks-notice").textContent = "Comment added to task activity.";
  } catch (error) { $("#tasks-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#task-template-list").addEventListener("click", async (event) => {
  const useButton = event.target.closest("[data-use-task-template]");
  const deleteButton = event.target.closest("[data-delete-task-template]");
  const button = useButton || deleteButton;
  if (!button) return;
  button.disabled = true;
  try {
    if (useButton) {
      await api("/api/task-templates/" + encodeURIComponent(useButton.dataset.useTaskTemplate) + "/tasks", { method: "POST", body: JSON.stringify({ workspace_id: null }) });
      $("#tasks-notice").textContent = "A new task was created from the template.";
      await loadTasks();
    } else if (deleteButton && window.confirm("Delete this task template? Existing tasks will not be affected.")) {
      await api("/api/task-templates/" + encodeURIComponent(deleteButton.dataset.deleteTaskTemplate), { method: "DELETE" });
      await loadTasks();
    }
  } catch (error) { $("#tasks-notice").textContent = error.message; }
  finally { button.disabled = false; }
});
$("#project-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = new FormData(event.currentTarget);
  try {
    const payload = Object.fromEntries(form.entries());
    if (event.currentTarget.dataset.mode === "edit") await api("/api/projects/"+event.currentTarget.dataset.id,{method:"PATCH",body:JSON.stringify(payload)});
    else await api("/api/projects",{method:"POST",body:JSON.stringify(payload)});
    projectDialog.close(); showNotice("Project saved."); await load();
  } catch(error) { showNotice(error.message); }
});
$("#shortcut-form").addEventListener("submit", async (event) => {
  event.preventDefault(); const form = event.currentTarget;
  const payload=Object.fromEntries(new FormData(form).entries());
  try {
    if (form.dataset.mode === "edit") await api("/api/shortcuts/"+form.dataset.id,{method:"PATCH",body:JSON.stringify(payload)});
    else await api("/api/shortcuts",{method:"POST",body:JSON.stringify(payload)});
    shortcutDialog.close(); showNotice("Shortcut saved."); await load();
  } catch(error) { showNotice(error.message); }
});
grid.addEventListener("click", async (event) => {
  const button=event.target.closest("button"); if (!button) return;
  const card=button.closest("[data-project]"); if (!card) return;
  const project=state.projects.find((item)=>item.id===card.dataset.project);
  try {
    if (button.classList.contains("collapse-project")) { state.collapsed[project.id]=!state.collapsed[project.id]; localStorage.setItem("xuq-central-command-center-collapsed",JSON.stringify(state.collapsed)); render(); }
    else if (button.classList.contains("move-project-up") || button.classList.contains("move-project-down")) {
      await reorder(state.projects.filter((item)=>item.parent_id===project.parent_id),project.id,button.classList.contains("move-project-up")?-1:1,(id)=>"/api/projects/"+id);
    } else if (button.classList.contains("add-shortcut")) {
      const form=$("#shortcut-form"), select=form.elements.project_id;
      form.reset(); select.innerHTML=state.projects.map((p)=>'<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+'</option>').join("");
      select.value=project.id; form.dataset.mode="create"; delete form.dataset.id;
      $("#shortcut-dialog-title").textContent="Add shortcut"; shortcutDialog.showModal();
    } else if (button.classList.contains("edit-project")) {
      const form=$("#project-form"); form.reset(); form.elements.name.value=project.name; form.elements.description.value=project.description; form.elements.notes.value=project.notes || ""; form.elements.icon.value=project.icon; form.elements.kind.value=project.kind || "project"; form.elements.status.value=project.status || "active"; refreshParentOptions(project.parent_id || "", project.id); form.dataset.mode="edit"; form.dataset.id=project.id; $("#project-dialog-title").textContent="Edit project"; projectDialog.showModal();
    } else if (button.classList.contains("delete-project")) {
      const children = state.projects.filter((item)=>item.parent_id===project.id);
      if (children.length) showNotice("Move or delete the "+children.length+" direct child workspace(s) before deleting this workspace.");
      else if (confirm("Delete this workspace and its shortcuts? This cannot be undone.")) { await api("/api/projects/"+project.id,{method:"DELETE"}); await load(); }
    } else {
      const row=button.closest("[data-shortcut]"); const shortcut=project.shortcuts.find((item)=>item.id===row.dataset.shortcut);
      if (button.classList.contains("move-shortcut-up") || button.classList.contains("move-shortcut-down")) {
        await reorder(project.shortcuts,shortcut.id,button.classList.contains("move-shortcut-up")?-1:1,(id)=>"/api/shortcuts/"+id);
      } else if (button.classList.contains("edit-shortcut")) {
        const form=$("#shortcut-form"), select=form.elements.project_id; form.reset();
        select.innerHTML=state.projects.map((p)=>'<option value="'+escapeHtml(p.id)+'">'+escapeHtml(p.name)+'</option>').join("");
        select.value=project.id; form.elements.title.value=shortcut.title; form.elements.url.value=shortcut.url;
        form.elements.category.value=shortcut.category; form.elements.description.value=shortcut.description || ""; form.elements.environment.value=shortcut.environment || "other"; form.elements.provider.value=shortcut.provider || "";
        form.dataset.mode="edit"; form.dataset.id=shortcut.id; $("#shortcut-dialog-title").textContent="Edit shortcut"; shortcutDialog.showModal();
      } else if (button.classList.contains("shortcut-star")) {
        await api("/api/shortcuts/"+shortcut.id,{method:"PATCH",body:JSON.stringify({favorite:!shortcut.favorite})}); await load();
      } else if (button.classList.contains("shortcut-delete") && confirm("Delete this shortcut?")) {
        await api("/api/shortcuts/"+shortcut.id,{method:"DELETE"}); await load();
      }
    }
  } catch(error) { showNotice(error.message); }
});
grid.addEventListener("click", (event) => {
  const link=event.target.closest(".shortcut-main"); if (!link) return;
  const row=link.closest("[data-shortcut]"); remember(row.dataset.shortcut); updateOverview();
});
$("#export-data").addEventListener("click", async () => {
  try {
    const data=await api("/api/export"); const blob=new Blob([JSON.stringify(data,null,2)],{type:"application/json"});
    const link=document.createElement("a"); link.href=URL.createObjectURL(blob); link.download="xuq-central-command-center-backup.json"; link.click();
    setTimeout(()=>URL.revokeObjectURL(link.href),1000);
  } catch(error) { showNotice(error.message); }
});
$("#import-file").addEventListener("change", async (event) => {
  const file=event.target.files[0]; if (!file) return;
  try {
    const data=JSON.parse(await file.text());
    if (!Array.isArray(data.projects)) throw new Error("This backup file is not valid.");
    if (!confirm("Import these projects and shortcuts? Existing projects will be kept.")) return;
    await api("/api/import",{method:"POST",body:JSON.stringify(data)}); await load(); showNotice("Backup imported.");
  } catch(error) { showNotice(error.message); } finally { event.target.value=""; }
});
document.addEventListener("keydown",(event)=>{
  if((event.metaKey||event.ctrlKey)&&event.key.toLowerCase()==="k"){event.preventDefault();$("#search").focus();}
  if(event.key==="/"&&!/INPUT|TEXTAREA|SELECT/.test(document.activeElement.tagName)){event.preventDefault();$("#search").focus();}
});
load();
loadOperations();
