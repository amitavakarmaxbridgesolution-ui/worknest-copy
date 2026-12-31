import { base44 } from "@/api/base44Client";

/** Calls a server function and surfaces the reason it gives when it refuses. */
export async function invokeFunction(name, payload) {
  try {
    return (await base44.functions.invoke(name, payload)).data;
  } catch (e) {
    throw new Error(e.response?.data?.error || e.data?.error || e.message);
  }
}
