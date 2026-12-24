// In place of `public` it stops everything: nothing reaches the service.
export default {
  fetch: () => new Response(null, { status: 503 }),
};
