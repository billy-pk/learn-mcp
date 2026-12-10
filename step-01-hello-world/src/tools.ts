import type { McpServer } from "@modelcontextprotocol/server";
import { z } from "zod";

// Neither tool changes anything or reaches outside the Worker.
const annotations = { readOnlyHint: true, openWorldHint: false };

// Names, descriptions and schemas are what the model reads to choose a tool.
export function registerTools(server: McpServer): void {
  server.registerTool(
    "greet",
    {
      title: "Greet someone",
      description:
        "Write a friendly greeting for a person by name. Use when the user asks to greet, welcome or say hello to someone. It does not tell the time.",
      inputSchema: z.object({
        name: z.string().trim().min(1).max(100).describe("The name of the person to greet"),
      }),
      outputSchema: z.object({ greeting: z.string() }),
      annotations,
    },
    async ({ name }) => {
      const greeting = `Hello, ${name}! Welcome to Stockroom.`;
      return {
        content: [{ type: "text", text: greeting }],
        structuredContent: { greeting },
      };
    },
  );

  server.registerTool(
    "get_time",
    {
      title: "Get the current time",
      description:
        "Get the current date and time, in UTC or in a given time zone. Use when the user asks what time or date it is, including in a particular city.",
      inputSchema: z.object({
        timezone: z
          .string()
          .max(64)
          .optional()
          .describe("IANA time zone name, such as Asia/Karachi or Europe/London. Defaults to UTC."),
      }),
      outputSchema: z.object({ timezone: z.string(), time: z.string() }),
      annotations,
    },
    async ({ timezone = "UTC" }) => {
      let time: string;
      try {
        time = new Intl.DateTimeFormat("en-GB", {
          timeZone: timezone,
          dateStyle: "full",
          timeStyle: "long",
        }).format(new Date());
      } catch (error) {
        // Intl throws RangeError for a zone it doesn't know. Tell the model how to retry.
        if (!(error instanceof RangeError)) throw error;
        return {
          isError: true,
          content: [
            {
              type: "text",
              text: `Unknown time zone "${timezone}". Use an IANA name such as Asia/Karachi, or leave it out for UTC.`,
            },
          ],
        };
      }
      return {
        content: [{ type: "text", text: `${time} (${timezone})` }],
        structuredContent: { timezone, time },
      };
    },
  );
}
