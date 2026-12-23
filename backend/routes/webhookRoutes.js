const express = require("express");
const { webhookAuth } = require("../middleware/webhookAuth");
const { requireJsonContentType } = require("../middleware/securityHeaders");

const router = express.Router();

// Non-JSON requests are refused before the body is read (Issue #911). The size
// limit is enforced by the raw body capture in webhookAuth.
router.use(requireJsonContentType);

/**
 * Authenticated ingress for external event notifications (Issue #581).
 *
 * Requests reaching the handler have already passed HMAC-SHA256 verification.
 * The handler only acknowledges receipt; state transitions driven by these
 * events must be added behind this authenticated boundary.
 */
router.post("/ingress", webhookAuth, (req, res) => {
  res.status(202).json({ success: true, received: true });
});

module.exports = router;
