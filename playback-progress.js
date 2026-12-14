function hasReachedMovieCredits(position, duration) {
  return Number.isFinite(position) && position >= 15 &&
    Number.isFinite(duration) && duration > 0 && duration - position <= 300;
}

if (typeof module !== 'undefined') {
  module.exports = { hasReachedMovieCredits };
}
