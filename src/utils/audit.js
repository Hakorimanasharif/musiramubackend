import AuditLog from "../models/AuditLog.js";

export const logAudit = async ({ actor, actorName, action, entityType = "", entityId = "", details = {} } = {}) => {
  try {
    await AuditLog.create({
      action,
      entityType,
      entityId: entityId ? String(entityId) : "",
      actor: actor?._id || actor || null,
      actorName: actorName || actor?.name || actor?.email || "",
      details: details && typeof details === "object" ? details : { value: details },
    });
  } catch (error) {
    console.warn("Audit log failed:", action, error.message);
  }
};

export const auditFromReq = (req, { action, entityType, entityId, details } = {}) =>
  logAudit({
    actor: req?.user?._id || req?.user,
    actorName: req?.user?.name || req?.user?.email || "",
    action,
    entityType,
    entityId,
    details,
  });
