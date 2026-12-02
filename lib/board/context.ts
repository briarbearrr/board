import { cache } from "react";
import { cookies, headers } from "next/headers";
import { notFound } from "next/navigation";
import { sessionClient } from "./session";
import { sites } from "./tenant";

export const currentSite = cache(async () => {
  const id = (await headers()).get("x-board-site");
  if (!id) notFound();
  const site = (await sites()).find(item => item.id === id);
  if (!site) notFound();
  return site;
});

export const cookieClient = cache(async () => {
  const [site, store] = await Promise.all([currentSite(), cookies()]);
  return sessionClient(site.id, {
    getAll: () => store.getAll(),
    setAll: (items) => {
      for (const item of items) {
        try {
          store.set(item.name, item.value, item.options);
        } catch {
          // Server Components receive refreshes from the proxy.
        }
      }
    },
  });
});
