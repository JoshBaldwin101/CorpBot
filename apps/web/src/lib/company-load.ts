export function companyLoadFailure(status: number | undefined): { missing: boolean; title: string } {
  if (status === 404) return { missing: true, title: "That corporation is not in this server." };
  return { missing: false, title: "This corporation could not be loaded." };
}
