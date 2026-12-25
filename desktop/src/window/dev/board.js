// Made-up data in the shape of `orch snapshot --json`, plus a sample log and diff.
window.BOARD = {
 "schema": 1,
 "now": 1798200000.0,
 "project": {
  "name": "harbor-shop",
  "root": "~/projects/harbor-shop"
 },
 "team": {
  "live": true,
  "owner": "app",
  "run": "demo",
  "pid": 4000,
  "started": 1798196000.0
 },
 "architect": {
  "provider": "claude",
  "model": null,
  "effort": null,
  "heartbeat": {
   "name": "architect",
   "status": "reviewing",
   "task": null,
   "note": "reviewing T-0011",
   "heartbeat": 1798199996.0,
   "pid": 4004,
   "model": null,
   "effort": null
  }
 },
 "agents": [
  {
   "id": "codex",
   "type": "codex",
   "role": "builder",
   "enabled": true,
   "builtin": true,
   "command": "",
   "bin": "codex",
   "heartbeat": {
    "name": "codex",
    "status": "working",
    "task": "T-0014",
    "note": "building",
    "heartbeat": 1798199998.0,
    "pid": 4002,
    "model": "gpt-6.2-sol",
    "effort": "medium"
   },
   "models": {
    "low": {
     "model": "gpt-6.1-terra",
     "effort": "low",
     "source": "config"
    },
    "medium": {
     "model": "gpt-6.2-sol",
     "effort": "medium",
     "source": "config"
    },
    "high": {
     "model": "gpt-6-astra",
     "effort": "high",
     "source": "config"
    }
   }
  },
  {
   "id": "gemini",
   "type": "gemini",
   "role": "builder",
   "enabled": true,
   "builtin": true,
   "command": "",
   "bin": "agy",
   "heartbeat": {
    "name": "gemini",
    "status": "working",
    "task": "T-0015",
    "note": "building",
    "heartbeat": 1798199997.0,
    "pid": 4003,
    "model": "gemini-4-hydrogen",
    "effort": "high"
   },
   "models": {
    "low": {
     "model": "gemini-4-hydrogen",
     "effort": "low",
     "source": "config"
    },
    "medium": {
     "model": "gemini-4-hydrogen",
     "effort": "medium",
     "source": "config"
    },
    "high": {
     "model": "gemini-4-neon",
     "effort": "high",
     "source": "config"
    }
   }
  },
  {
   "id": "sonnet",
   "type": "claude",
   "role": "builder",
   "enabled": true,
   "builtin": true,
   "command": "",
   "bin": "claude",
   "heartbeat": {
    "name": "sonnet",
    "status": "idle",
    "task": null,
    "note": "waiting for tasks",
    "heartbeat": 1798199995.0,
    "pid": 4005,
    "model": "sonnet",
    "effort": "medium"
   },
   "models": {
    "low": {
     "model": "sonnet",
     "effort": "low",
     "source": "config"
    },
    "medium": {
     "model": "sonnet",
     "effort": "medium",
     "source": "config"
    },
    "high": {
     "model": "sonnet",
     "effort": "high",
     "source": "config"
    }
   }
  },
  {
   "id": "local",
   "type": "ollama",
   "role": "builder",
   "enabled": false,
   "builtin": false,
   "command": "",
   "bin": "codex",
   "heartbeat": {
    "name": "local",
    "status": "off",
    "task": null,
    "note": "turned off",
    "heartbeat": 1798199980.0,
    "pid": 4020,
    "model": "qwen2.5-coder:14b",
    "effort": "medium"
   },
   "models": {
    "low": {
     "model": "qwen2.5-coder:14b",
     "effort": "low",
     "source": "config"
    },
    "medium": {
     "model": "qwen2.5-coder:14b",
     "effort": "medium",
     "source": "config"
    },
    "high": {
     "model": "qwen2.5-coder:14b",
     "effort": "high",
     "source": "config"
    }
   }
  }
 ],
 "tasks": [
  {
   "id": "T-0008",
   "title": "Database schema for orders",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Database schema for orders\n- Add tests\n\nDon't:\n- touch other files",
   "to": "codex",
   "from": "architect",
   "priority": 2,
   "effort": "medium",
   "deps": [],
   "files": [
    "db/**"
   ],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "done",
   "created": 1798188000.0,
   "updated": 1798199940.0,
   "started": 1798192000.0,
   "finished": 1798198000.0,
   "notes": [],
   "result": "## RESULT\nStatus: done\nSummary: Added orders and order lines\nFiles changed:\n- db/schema.sql\nVerify:\n- npm test -> 48 passed\nNotes for architect:\n- none",
   "model": "gpt-6.2-sol",
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  },
  {
   "id": "T-0009",
   "title": "Product list page",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Product list page\n- Add tests\n\nDon't:\n- touch other files",
   "to": "gemini",
   "from": "architect",
   "priority": 2,
   "effort": "medium",
   "deps": [],
   "files": [
    "web/products/**"
   ],
   "cwd": "web",
   "accept": "npm test passes",
   "status": "done",
   "created": 1798188600.0,
   "updated": 1798199940.0,
   "started": 1798192400.0,
   "finished": 1798198100.0,
   "notes": [],
   "result": "## RESULT\nStatus: done\nSummary: Built the product list\nFiles changed:\n- web/products/page.tsx\nVerify:\n- npm test -> 48 passed\nNotes for architect:\n- none",
   "model": null,
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  },
  {
   "id": "T-0010",
   "title": "Rate limit for login",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Rate limit for login\n- Add tests\n\nDon't:\n- touch other files",
   "to": "codex",
   "from": "architect",
   "priority": 2,
   "effort": "medium",
   "deps": [],
   "files": [],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "cancelled",
   "created": 1798189800.0,
   "updated": 1798199940.0,
   "started": 1798193200.0,
   "finished": 1798198300.0,
   "notes": [],
   "result": "",
   "model": "gpt-6.2-sol",
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  },
  {
   "id": "T-0011",
   "title": "Checkout form with validation",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Checkout form with validation\n- Add tests\n\nDon't:\n- touch other files",
   "to": "sonnet",
   "from": "architect",
   "priority": 1,
   "effort": "medium",
   "deps": [
    "T-0008"
   ],
   "files": [
    "web/checkout/**"
   ],
   "cwd": "web",
   "accept": "npm test passes",
   "status": "review",
   "created": 1798197000.0,
   "updated": 1798199940.0,
   "started": 1798198000.0,
   "finished": 1798199500.0,
   "notes": [],
   "result": "## RESULT\nStatus: done\nSummary: Built the checkout form. Card fields show errors as you type, and the form keeps its values after a failed payment.\nFiles changed:\n- web/checkout/form.tsx\n- web/checkout/form.test.tsx\nVerify:\n- npm test -> 48 passed\nNotes for architect:\n- none",
   "model": null,
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  },
  {
   "id": "T-0012",
   "title": "Email receipt after payment",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Email receipt after payment\n- Add tests\n\nDon't:\n- touch other files",
   "to": "codex",
   "from": "architect",
   "priority": 2,
   "effort": "low",
   "deps": [
    "T-0008"
   ],
   "files": [
    "api/mail/**"
   ],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "review",
   "created": 1798197300.0,
   "updated": 1798199940.0,
   "started": 1798198200.0,
   "finished": 1798199550.0,
   "notes": [],
   "result": "## RESULT\nStatus: done\nSummary: Sends a receipt with the order lines\nFiles changed:\n- api/mail/receipt.ts\nVerify:\n- npm test -> 48 passed\nNotes for architect:\n- none",
   "model": "gpt-6.2-sol",
   "model_override": null,
   "run_effort": "low",
   "attempts": 1
  },
  {
   "id": "T-0013",
   "title": "Import old customers from CSV",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Import old customers from CSV\n- Add tests\n\nDon't:\n- touch other files",
   "to": "gemini",
   "from": "architect",
   "priority": 2,
   "effort": "medium",
   "deps": [],
   "files": [
    "scripts/import/**"
   ],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "blocked",
   "created": 1798197600.0,
   "updated": 1798199940.0,
   "started": 1798198400.0,
   "finished": null,
   "notes": [
    {
     "from": "gemini",
     "ts": 1798199700.0,
     "text": "BLOCKED: the sample file customers.csv is missing"
    }
   ],
   "result": "",
   "model": null,
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  },
  {
   "id": "T-0014",
   "title": "Payments API with retries",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Payments API with retries\n- Add tests\n\nDon't:\n- touch other files",
   "to": "codex",
   "from": "architect",
   "priority": 1,
   "effort": "high",
   "deps": [
    "T-0008"
   ],
   "files": [
    "api/payments/**"
   ],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "running",
   "created": 1798198680.0,
   "updated": 1798199940.0,
   "started": 1798199120.0,
   "finished": null,
   "notes": [
    {
     "from": "architect",
     "ts": 1798199700.0,
     "text": "CHANGES REQUESTED: 1) retry must not charge twice 2) add a test for a slow bank reply"
    }
   ],
   "result": "",
   "model": "gpt-6.2-sol",
   "model_override": null,
   "run_effort": "high",
   "attempts": 1
  },
  {
   "id": "T-0015",
   "title": "Order history page",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Order history page\n- Add tests\n\nDon't:\n- touch other files",
   "to": "gemini",
   "from": "architect",
   "priority": 2,
   "effort": "medium",
   "deps": [
    "T-0009"
   ],
   "files": [
    "web/orders/**"
   ],
   "cwd": "web",
   "accept": "npm test passes",
   "status": "running",
   "created": 1798199280.0,
   "updated": 1798199940.0,
   "started": 1798199520.0,
   "finished": null,
   "notes": [],
   "result": "",
   "model": null,
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  },
  {
   "id": "T-0016",
   "title": "Search with typo tolerance",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Search with typo tolerance\n- Add tests\n\nDon't:\n- touch other files",
   "to": "sonnet",
   "from": "architect",
   "priority": 2,
   "effort": "high",
   "deps": [],
   "files": [
    "api/search/**"
   ],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "failed",
   "created": 1798197900.0,
   "updated": 1798199940.0,
   "started": 1798198600.0,
   "finished": 1798199650.0,
   "notes": [],
   "result": "Timed out after 45 minutes",
   "model": null,
   "model_override": null,
   "run_effort": "high",
   "attempts": 1
  },
  {
   "id": "T-0017",
   "title": "Refund flow",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Refund flow\n- Add tests\n\nDon't:\n- touch other files",
   "to": "codex",
   "from": "architect",
   "priority": 1,
   "effort": "high",
   "deps": [
    "T-0014"
   ],
   "files": [
    "api/refunds/**"
   ],
   "cwd": "api",
   "accept": "npm test passes",
   "status": "queued",
   "created": 1798199400.0,
   "updated": 1798199940.0,
   "started": null,
   "finished": null,
   "notes": [],
   "result": "",
   "model": "gpt-6.2-sol",
   "model_override": null,
   "run_effort": "high",
   "attempts": 1
  },
  {
   "id": "T-0018",
   "title": "Écran de paiement en français: très long titre pour vérifier que la mise en page tient bon 漢字 🚀",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Écran de paiement en français: très long titre pour vérifier que la mise en page tient bon 漢字 🚀\n- Add tests\n\nDon't:\n- touch other files",
   "to": "sonnet",
   "from": "architect",
   "priority": 2,
   "effort": "low",
   "deps": [
    "T-0011"
   ],
   "files": [
    "web/i18n/**"
   ],
   "cwd": "web",
   "accept": "npm test passes",
   "status": "queued",
   "created": 1798199460.0,
   "updated": 1798199940.0,
   "started": null,
   "finished": null,
   "notes": [],
   "result": "",
   "model": null,
   "model_override": null,
   "run_effort": "low",
   "attempts": 1
  },
  {
   "id": "T-0019",
   "title": "Accessibility pass on all forms",
   "body": "Context: Harbor Shop is a small online store.\n\nDo:\n- Accessibility pass on all forms\n- Add tests\n\nDon't:\n- touch other files",
   "to": "any",
   "from": "architect",
   "priority": 3,
   "effort": "medium",
   "deps": [
    "T-0011"
   ],
   "files": [
    "web/**"
   ],
   "cwd": "web",
   "accept": "npm test passes",
   "status": "queued",
   "created": 1798199520.0,
   "updated": 1798199940.0,
   "started": null,
   "finished": null,
   "notes": [],
   "result": "",
   "model": null,
   "model_override": null,
   "run_effort": "medium",
   "attempts": 1
  }
 ],
 "counts": {
  "queued": 3,
  "running": 2,
  "review": 2,
  "blocked": 1,
  "done": 2,
  "failed": 1,
  "cancelled": 1
 },
 "config": {
  "dashboard.motion": {
   "value": "on",
   "source": "config"
  },
  "worker.poll": {
   "value": 4,
   "source": "config"
  },
  "worker.timeout_min": {
   "value": 45,
   "source": "config"
  }
 },
 "events": [
  {
   "ts": 1798199400.0,
   "type": "add",
   "from": "architect",
   "to": "codex",
   "text": "Refund flow",
   "task": "T-0017"
  },
  {
   "ts": 1798199460.0,
   "type": "reject",
   "from": "architect",
   "to": "codex",
   "text": "retry must not charge twice",
   "task": "T-0014"
  },
  {
   "ts": 1798199520.0,
   "type": "claim",
   "from": "codex",
   "to": null,
   "text": "started",
   "task": "T-0014"
  },
  {
   "ts": 1798199580.0,
   "type": "block",
   "from": "gemini",
   "to": "architect",
   "text": "the sample file customers.csv is missing",
   "task": "T-0013"
  },
  {
   "ts": 1798199640.0,
   "type": "claim",
   "from": "gemini",
   "to": null,
   "text": "started",
   "task": "T-0015"
  },
  {
   "ts": 1798199700.0,
   "type": "fail",
   "from": "sonnet",
   "to": "architect",
   "text": "timed out",
   "task": "T-0016"
  },
  {
   "ts": 1798199760.0,
   "type": "msg",
   "from": "architect",
   "to": "all",
   "text": "Checkout is the priority today",
   "task": null
  },
  {
   "ts": 1798199820.0,
   "type": "submit",
   "from": "codex",
   "to": "architect",
   "text": "ready for review",
   "task": "T-0012"
  },
  {
   "ts": 1798199880.0,
   "type": "submit",
   "from": "sonnet",
   "to": "architect",
   "text": "ready for review",
   "task": "T-0011"
  }
 ]
};
window.LOG = [
 "Reading api/payments/charge.ts",
 "· Edit: api/payments/charge.ts",
 "I will store the idempotency key before calling the bank.",
 "· Bash: npm test -- payments",
 "PASS api/payments/charge.test.ts (11 tests)",
 "FAIL api/payments/retry.test.ts",
 "  expected 1 charge, got 2",
 "The retry path misses the key. Fixing it now.",
 "· Edit: api/payments/retry.ts"
];
window.DIFF = "--- a/web/checkout/form.tsx\n+++ b/web/checkout/form.tsx\n@@ -12,7 +12,12 @@ export function CheckoutForm() {\n   const [values, setValues] = useState(empty);\n-  const submit = () => send(values);\n+  const submit = async () => {\n+    const errors = validate(values);\n+    if (errors.length) return show(errors);\n+    await send(values);\n+  };\n   return (\n     <form onSubmit={submit}>\n";
