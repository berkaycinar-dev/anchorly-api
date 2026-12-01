import { z } from "zod";
import { PROJECT_COLORS } from "../constants/projects.js";

const projectName = z.string().trim().min(1).max(100);
const projectColor = z.enum(PROJECT_COLORS);

export const projectIdParams = z.object({ id: z.uuid() });

export const createProjectSchema = z.strictObject({
  id: z.uuid(),
  name: projectName,
  color: projectColor.optional(),
});

export const updateProjectSchema = z
  .strictObject({
    name: projectName.optional(),
    color: projectColor.optional(),
  })
  .refine((body) => body.name !== undefined || body.color !== undefined, {
    message: "Send a name or a color",
  });
