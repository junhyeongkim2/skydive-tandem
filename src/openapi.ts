/** OpenAPI 3.1 description of the HTTP API, for ChatGPT Actions, Pickle mini apps and the like. */
export function openApiSpec(serverUrl: string) {
  const job = {
    type: "object",
    properties: {
      job_id: { type: "string" },
      state: {
        type: "string",
        enum: [
          "queued",
          "awaiting_approval",
          "waiting_for_desktop",
          "submitting",
          "awaiting_return",
          "speaking",
          "running",
          "verifying",
          "completed",
          "failed",
          "timeout",
          "cancelled",
          "uncertain",
          "rejected",
        ],
      },
      done: { type: "boolean" },
      verified: { type: ["boolean", "null"], description: "true when expected_text appeared, null when nothing was checked" },
      task: { type: "string" },
      app: { type: "string" },
      error: { type: "string" },
      warning: { type: "string" },
      elapsed_ms: { type: "integer" },
      next: { type: "string", description: "What the caller should do next" },
    },
  };
  return {
    openapi: "3.1.0",
    info: {
      title: "Skydive Tandem",
      version: "0.1.0",
      description:
        "Hand UI tasks to OpenAI Skydive on the owner's Mac and get verified results back. " +
        "Every job waits for the owner to approve it on the Mac. Jobs are asynchronous: create one, then poll it.",
    },
    servers: [{ url: serverUrl }],
    components: {
      securitySchemes: { bearer: { type: "http", scheme: "bearer" } },
      schemas: { Job: job },
    },
    security: [{ bearer: [] }],
    paths: {
      "/v1/status": {
        get: { operationId: "getStatus", summary: "Is Skydive ready?", responses: { "200": { description: "Status" } } },
      },
      "/v1/apps": {
        get: { operationId: "listApps", summary: "Apps open on the Mac", responses: { "200": { description: "Apps" } } },
      },
      "/v1/jobs": {
        get: {
          operationId: "listJobs",
          summary: "Recent jobs",
          parameters: [{ name: "limit", in: "query", schema: { type: "integer", minimum: 1, maximum: 50 } }],
          responses: { "200": { description: "Jobs" } },
        },
        post: {
          operationId: "createJob",
          summary: "Hand one UI task to Skydive",
          requestBody: {
            required: true,
            content: {
              "application/json": {
                schema: {
                  type: "object",
                  required: ["task", "app"],
                  properties: {
                    task: { type: "string", maxLength: 1200, description: "One concrete UI task" },
                    app: { type: "string", description: "Bundle id or name of an open app" },
                    expected_text: { type: "string", description: "Text that appears only on success" },
                    timeout_seconds: { type: "integer", minimum: 5, maximum: 1800 },
                    wait_seconds: { type: "integer", minimum: 0, maximum: 600 },
                    screenshot: { type: "boolean" },
                    client: { type: "string", description: "Your assistant's name, shown in the approval dialog" },
                  },
                },
              },
            },
          },
          responses: {
            "200": { description: "Finished", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } },
            "202": { description: "Still running", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } },
            "403": { description: "Refused by policy" },
          },
        },
      },
      "/v1/jobs/{job_id}": {
        get: {
          operationId: "getJob",
          summary: "Job state and result",
          parameters: [
            { name: "job_id", in: "path", required: true, schema: { type: "string" } },
            { name: "wait", in: "query", schema: { type: "integer", minimum: 0, maximum: 600 } },
          ],
          responses: { "200": { description: "Job", content: { "application/json": { schema: { $ref: "#/components/schemas/Job" } } } } },
        },
      },
      "/v1/jobs/{job_id}/cancel": {
        post: {
          operationId: "cancelJob",
          summary: "Cancel a job (presses Stop if running)",
          parameters: [{ name: "job_id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "Job" } },
        },
      },
      "/v1/jobs/{job_id}/screenshot": {
        get: {
          operationId: "getJobScreenshot",
          summary: "Screenshot taken when the job ended",
          parameters: [{ name: "job_id", in: "path", required: true, schema: { type: "string" } }],
          responses: { "200": { description: "PNG", content: { "image/png": {} } } },
        },
      },
    },
  };
}
