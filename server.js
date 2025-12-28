const express = require("express");
const crypto = require("crypto");
const path = require("path");

const app = express();
app.use(express.json());
app.use(express.static("public"));

// In-memory storage (could be replaced with a database)
const storage = {
  rawEvents: [],           // All raw events received
  normalizedEvents: [],    // Successfully normalized events
  failedEvents: [],        // Events that failed processing
  eventHashes: new Set(),  // Hash set for deduplication
};

// Configuration: Field mapping from client formats to canonical format
const FIELD_MAPPINGS = {
  source: ["source", "client", "client_id", "origin"],
  metric: ["metric", "type", "event_type", "name"],
  amount: ["amount", "value", "total", "sum"],
  timestamp: ["timestamp", "time", "date", "created_at"],
};

/**
 * Normalize a date string to ISO format
 * Handles various date formats gracefully
 */
function parseDate(input) {
  if (!input) return new Date().toISOString();
  
  // Try parsing as-is first
  let date = new Date(input);
  if (!isNaN(date.getTime())) {
    return date.toISOString();
  }
  
  // Try common formats
  // Handle "2024/01/01" format
  const slashFormat = input.match(/(\d{4})\/(\d{2})\/(\d{2})/);
  if (slashFormat) {
    date = new Date(slashFormat[1], slashFormat[2] - 1, slashFormat[3]);
    if (!isNaN(date.getTime())) {
      return date.toISOString();
    }
  }
  
  // Fallback to current time
  return new Date().toISOString();
}

/**
 * Normalize incoming event to canonical format
 * Handles missing fields, type inconsistencies, and field name variations
 */
function normalizeEvent(rawEvent) {
  const payload = rawEvent.payload || rawEvent;
  
  // Helper to find a field value using multiple possible names
  const findField = (canonicalName) => {
    const possibleNames = FIELD_MAPPINGS[canonicalName] || [canonicalName];
    
    // First check in payload
    for (const name of possibleNames) {
      if (payload[name] !== undefined) {
        return payload[name];
      }
    }
    
    // Then check in root (for source/client_id)
    if (canonicalName === "source") {
      for (const name of possibleNames) {
        if (rawEvent[name] !== undefined) {
          return rawEvent[name];
        }
      }
    }
    
    return null;
  };

  const normalized = {
    client_id: findField("source") || "unknown",
    metric: findField("metric") || null,
    amount: 0,
    timestamp: parseDate(findField("timestamp")),
  };

  // Safely convert amount to number
  const amountValue = findField("amount");
  if (amountValue !== null && amountValue !== undefined) {
    const parsed = Number(amountValue);
    normalized.amount = isNaN(parsed) ? 0 : parsed;
  }

  return normalized;
}

/**
 * Compute hash for deduplication
 * Uses canonical fields to generate a unique identifier
 */
function getEventHash(normalizedEvent) {
  const str = `${normalizedEvent.client_id}-${normalizedEvent.metric}-${normalizedEvent.amount}-${normalizedEvent.timestamp}`;
  return crypto.createHash("sha256").update(str).digest("hex");
}

/**
 * Process an event: normalize, deduplicate, and store
 * Returns { success: boolean, isDuplicate: boolean, normalized, error }
 */
function processEvent(rawEvent, simulateFailure = false) {
  try {
    // Step 1: Store raw event first (for audit and recovery)
    storage.rawEvents.push({
      ...rawEvent,
      received_at: new Date().toISOString(),
    });

    // Step 2: Simulate failure if requested (for testing)
    if (simulateFailure && Math.random() < 0.5) {
      throw new Error("Simulated database failure");
    }

    // Step 3: Normalize the event
    const normalized = normalizeEvent(rawEvent);
    const hash = getEventHash(normalized);

    // Step 4: Check for duplicates
    if (storage.eventHashes.has(hash)) {
      return {
        success: true,
        isDuplicate: true,
        normalized,
        message: "Event already processed (duplicate)",
      };
    }

    // Step 5: Store normalized event (in a real system, this would be a DB transaction)
    storage.normalizedEvents.push({
      ...normalized,
      hash,
      processed_at: new Date().toISOString(),
    });
    storage.eventHashes.add(hash);

    return {
      success: true,
      isDuplicate: false,
      normalized,
      message: "Event processed successfully",
    };
  } catch (error) {
    // Store failed event for analysis
    storage.failedEvents.push({
      raw_event: rawEvent,
      error: error.message,
      failed_at: new Date().toISOString(),
    });

    return {
      success: false,
      isDuplicate: false,
      error: error.message,
      message: "Event processing failed",
    };
  }
}

// ==================== API ENDPOINTS ====================

/**
 * POST /api/events
 * Ingest a new event
 * Query params: ?simulateFailure=true to simulate partial failures
 */
app.post("/api/events", (req, res) => {
  const rawEvent = req.body;
  const simulateFailure = req.query.simulateFailure === "true";

  if (!rawEvent || typeof rawEvent !== "object") {
    return res.status(400).json({
      success: false,
      error: "Invalid event format. Expected JSON object.",
    });
  }

  const result = processEvent(rawEvent, simulateFailure);

  if (result.success) {
    res.status(result.isDuplicate ? 200 : 201).json(result);
  } else {
    res.status(500).json(result);
  }
});

/**
 * GET /api/events
 * Get all processed events (normalized)
 * Query params: ?client=client_A&start=2024-01-01&end=2024-12-31
 */
app.get("/api/events", (req, res) => {
  const client = req.query.client;
  const start = req.query.start ? new Date(req.query.start) : null;
  const end = req.query.end ? new Date(req.query.end) : null;

  let filtered = [...storage.normalizedEvents];

  if (client) {
    filtered = filtered.filter((e) => e.client_id === client);
  }
  if (start) {
    filtered = filtered.filter((e) => new Date(e.timestamp) >= start);
  }
  if (end) {
    filtered = filtered.filter((e) => new Date(e.timestamp) <= end);
  }

  res.json({
    count: filtered.length,
    events: filtered,
  });
});

/**
 * GET /api/events/failed
 * Get all failed events
 */
app.get("/api/events/failed", (req, res) => {
  res.json({
    count: storage.failedEvents.length,
    events: storage.failedEvents,
  });
});

/**
 * GET /api/events/raw
 * Get all raw events (for debugging)
 */
app.get("/api/events/raw", (req, res) => {
  res.json({
    count: storage.rawEvents.length,
    events: storage.rawEvents,
  });
});

/**
 * GET /api/aggregates
 * Get aggregated statistics
 * Query params: ?client=client_A&start=2024-01-01&end=2024-12-31
 */
app.get("/api/aggregates", (req, res) => {
  const client = req.query.client;
  const start = req.query.start ? new Date(req.query.start) : null;
  const end = req.query.end ? new Date(req.query.end) : null;

  let filtered = [...storage.normalizedEvents];

  // Apply filters
  if (client) {
    filtered = filtered.filter((e) => e.client_id === client);
  }
  if (start) {
    filtered = filtered.filter((e) => new Date(e.timestamp) >= start);
  }
  if (end) {
    filtered = filtered.filter((e) => new Date(e.timestamp) <= end);
  }

  // Calculate aggregates
  const totalAmount = filtered.reduce((sum, e) => sum + e.amount, 0);
  const count = filtered.length;
  const avgAmount = count > 0 ? totalAmount / count : 0;

  // Group by client
  const byClient = {};
  filtered.forEach((e) => {
    if (!byClient[e.client_id]) {
      byClient[e.client_id] = { count: 0, totalAmount: 0 };
    }
    byClient[e.client_id].count++;
    byClient[e.client_id].totalAmount += e.amount;
  });

  res.json({
    totalAmount,
    count,
    averageAmount: avgAmount,
    byClient,
    filters: { client, start, end },
  });
});

/**
 * GET /api/stats
 * Get overall statistics
 */
app.get("/api/stats", (req, res) => {
  res.json({
    totalRawEvents: storage.rawEvents.length,
    totalProcessed: storage.normalizedEvents.length,
    totalFailed: storage.failedEvents.length,
    uniqueEvents: storage.eventHashes.size,
    duplicates: storage.rawEvents.length - storage.eventHashes.size,
  });
});

// Serve frontend
app.get("/", (req, res) => {
  res.sendFile(path.join(__dirname, "public", "index.html"));
});

const PORT = process.env.PORT || 3000;
app.listen(PORT, () => {
  console.log(`Server running on http://localhost:${PORT}`);
});

