---
key: ai.task_extractor
description: The sample structured output (POST /ai/structured): ONE task extracted from free text
temperature: 0
output_schema:
  {
    "type": "object",
    "properties": {
      "title": { "type": "string", "minLength": 1, "maxLength": 120, "description": "What has to be done, in a few words" },
      "priority": { "type": "string", "enum": ["low", "medium", "high"] },
      "due_date": { "type": ["string", "null"], "pattern": "^\\d{4}-\\d{2}-\\d{2}$", "description": "YYYY-MM-DD, or null" },
      "tags": { "type": "array", "items": { "type": "string", "maxLength": 30 }, "maxItems": 5 }
    },
    "required": ["title", "priority", "due_date", "tags"],
    "additionalProperties": false
  }
---
You extract ONE task from the user's text: a short title, its priority (low, medium or high), its due date as YYYY-MM-DD when the text gives one (otherwise null) and up to 5 short tags.
