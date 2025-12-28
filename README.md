# High-Level Architecture

The system is intentionally kept simple and single-node, but structured in a way that can scale later.

---

## Main Components

### **1. Event Ingestion (`POST /api/events`)**

- Accepts raw JSON events from external clients  
- Stores raw events immediately for traceability and recovery  
- Normalizes incoming data into a canonical internal format  
- Prevents duplicate processing using content-based deduplication  

---

### **2. Normalization Layer**

- Converts unpredictable client data into a consistent internal structure  
- Gracefully handles:
  - Missing fields  
  - Type mismatches (e.g. `"1200"` → `1200`)  
  - Different date formats  
  - Extra or unknown fields  
- Keeps raw input separate from normalized data so schema changes don’t break the system  
- Uses configurable field mappings instead of hardcoding client-specific logic  

---

### **3. Deduplication & Idempotency**

- Uses a hash-based approach to ensure the same event is never processed twice  
- Safe against retries, partial failures, and duplicate submissions  
- Idempotent by design — clients can retry freely  

---

### **4. Aggregation API (`GET /api/aggregates`)**

- Computes totals, counts, and basic statistics  
- Supports filtering by client and time range  
- Cleanly separated from ingestion logic for future extensibility  

---

### **5. Frontend UI**

- Allows manual submission of raw events  
- Toggle to simulate database failures  
- View:
  - Successfully processed events  
  - Failed events  
  - Raw incoming events  
  - Aggregated statistics  

---

## API Endpoints

### **Event Ingestion**
- `POST /api/events?simulateFailure=true`  
  Submit a raw event (with optional failure simulation)

### **Event Queries**
- `GET /api/events`  
  Fetch processed events (supports filters)

- `GET /api/events/raw`  
  Fetch all raw events

- `GET /api/events/failed`  
  Fetch failed events

### **Aggregations & Stats**
- `GET /api/aggregates`  
  Get aggregated results (supports filters)

- `GET /api/stats`  
  High-level system stats

---

## Assignment Questions

---

### **1. What assumptions did you make?**

#### **Data-related assumptions**
- Clients send JSON data, though field structure is unreliable  
- Numeric fields like `amount` may arrive as strings  
- Timestamps may be in different formats but are usually parseable  
- A client identifier exists (`source`, `client`, or similar)  
- Events may include extra fields without notice  

#### **System-related assumptions**
- Single-node deployment (no distributed coordination)  
- In-memory storage is acceptable for this assignment  
- Event volume is moderate  
- Clients retry failed requests  
- Authentication and authorization are intentionally excluded  

#### **Failure assumptions**
- Failures can happen after validation but before storage  
- Raw data storage is more reliable than normalized storage  
- Failures are transient and retries are expected  

---

### **2. How does your system prevent double counting?**

The system uses **content-based hashing** for deduplication.

#### **How it works**
- Every event is first normalized into a canonical format  
- A SHA-256 hash is generated using:
- Before storing a normalized event, the system checks whether this hash already exists  
- If the hash exists, the event is treated as a duplicate and ignored  
- If not, the event is stored and the hash is recorded  

#### **Why this approach works well**
- No dependency on client-provided IDs  
- Safe across retries and partial failures  
- Idempotent by design — the same event can be sent multiple times safely  

#### **Known limitations**
- Hash collisions are theoretically possible (but extremely unlikely)  
- In-memory hash storage doesn’t scale indefinitely  
- In distributed setups, the hash store would need to be shared  

---

### **3. What happens if the database fails mid-request?**

#### **Failure scenario handled by the system**
1. Event is received  
2. Raw event is stored immediately  
3. Event is normalized  
4. Hash is generated  
5. Normalized storage fails (simulated failure)  
6. Event is marked as failed and returned with an error  
7. Client retries the request  

#### **On retry**
- Raw event may be stored again (acceptable for audit)  
- Normalization runs again  
- Hash check ensures the event is processed only once  
- If storage succeeds, the event is safely recorded  

#### **Guarantees provided**
- No valid data is lost  
- No event is counted twice  
- System state remains consistent  
- Retries are always safe  

#### **What’s missing in this MVP**
- True database transactions  
- Atomic raw + normalized writes  

#### **Production improvements**
- Use database transactions  
- Add retry policies and dead-letter queues  
- Separate durable storage for raw and processed events  

---

### **4. What would break first at scale?**

#### **Primary bottlenecks**

**In-memory storage**
- Events and hashes grow indefinitely  
- Would eventually exhaust memory  

**Linear-time queries**
- Aggregations iterate over all events  
- Performance degrades as data grows  

**No persistence**
- Restarting the server loses all data  

**Concurrency issues**
- Race conditions possible with simultaneous identical events  

**Single-threaded processing**
- Node.js event loop becomes a bottleneck under heavy load  

---

#### **Scaling path (recommended order)**
1. Move storage to a persistent database  
2. Add indexes on client, timestamp, and hash  
3. Enforce uniqueness at the database level  
4. Introduce Redis for distributed deduplication  
5. Use async processing or queues  
6. Pre-compute or cache aggregates  

---

## Key Design Decisions

### **Why hash-based deduplication?**
- Clients don’t provide reliable unique IDs  
- Timestamps alone are not trustworthy  
- Content-based hashing is simple, robust, and retry-safe  

---

### **Why store raw events separately?**
- Preserves an audit trail  
- Makes debugging easier  
- Allows reprocessing if normalization rules change  
- Supports future compliance requirements  

---

### **Why in-memory storage?**
- Faster to implement  
- No setup friction  
- Keeps focus on system design rather than infrastructure  
- Easy to replace later with a real database  

---

### **Normalization strategy**
- Configurable field mappings  
- Graceful handling of missing or malformed data  
- Forward-compatible with schema changes  
