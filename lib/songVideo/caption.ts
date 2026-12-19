// The caption that goes with a song's video, with the link to buy it. Shared
// by the email and the song's "Song video" panel.
export function songVideoCaption(title: string, artistName: string, link: string, isPreorder = false): string {
  return isPreorder
    ? `"${title}" by ${artistName} is coming soon 🎶 Hear it and pre-order on Fyby: ${link}`
    : `New music: "${title}" by ${artistName} 🎶 Hear it and buy it straight from the artist on Fyby: ${link}`;
}
