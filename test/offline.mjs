/** Tests never reach the internet: what no test answers itself is refused and listed. */
export async function offline(context) {
  const refused = [];
  await context.route((url) => url.hostname !== 'localhost', (route) => {
    refused.push(route.request().url());
    return route.abort();
  });
  return refused;
}
