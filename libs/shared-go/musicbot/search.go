package musicbot

import (
	"slices"
	"strings"
	"unicode"
)

func Search(tracks []Track, query string, limit int) []Track {
	query = searchText(query)
	terms := strings.Fields(query)
	type match struct {
		track Track
		title string
		score int
	}
	matches := make([]match, 0)
	for _, track := range tracks {
		title := searchText(track.Title)
		if score := scoreTitle(title, query, terms); score >= 0 {
			matches = append(matches, match{track, title, score})
		}
	}
	slices.SortStableFunc(matches, func(a, b match) int {
		if a.track.Source != b.track.Source {
			if a.track.Source == Local {
				return -1
			}
			return 1
		}
		if a.score != b.score {
			return a.score - b.score
		}
		return strings.Compare(a.title, b.title)
	})
	out := make([]Track, 0, min(len(matches), limit))
	seen := make(map[string]string)
	for _, m := range matches {
		// Prefer a local copy with the same normalized full title. Keep
		// separately named versions and multiple versions from one source.
		if origin, ok := seen[m.title]; ok && origin != m.track.Source {
			continue
		}
		seen[m.title] = m.track.Source
		out = append(out, m.track)
		if len(out) == limit {
			break
		}
	}
	return out
}

func searchText(text string) string {
	normalized := strings.Map(func(r rune) rune {
		if unicode.IsLetter(r) || unicode.IsDigit(r) {
			return unicode.ToLower(r)
		}
		return ' '
	}, text)
	return strings.Join(strings.Fields(normalized), " ")
}

func scoreTitle(title, query string, terms []string) int {
	switch {
	case title == query, query == "":
		return 0
	case strings.HasPrefix(title, query):
		return 1
	case strings.Contains(title, query):
		return 2
	case len(terms) > 12:
		return -1
	}
	titleWords := strings.Fields(title)
	score := 3
	for _, term := range terms {
		runes := []rune(term)
		limit := 0
		if len(runes) >= 3 {
			limit = 1
		}
		if len(runes) >= 7 {
			limit = 2
		}
		best := limit + 1
		for _, word := range titleWords {
			if strings.Contains(word, term) {
				best = 0
				break
			}
			right := []rune(word)
			if limit == 0 || len(right) < len(runes)-limit || len(right) > len(runes)+limit {
				continue
			}
			best = min(best, editDistance(runes, right))
		}
		if best > limit {
			return -1
		}
		score += best
	}
	return score
}

// Optimal string alignment counts adjacent transposition as one edit.
func editDistance(left, right []rune) int {
	older := make([]int, len(right)+1)
	row := make([]int, len(right)+1)
	next := make([]int, len(right)+1)
	for j := range row {
		row[j] = j
	}
	for i, a := range left {
		next[0] = i + 1
		for j, b := range right {
			sub := row[j]
			if a != b {
				sub++
			}
			next[j+1] = min(row[j+1]+1, next[j]+1, sub)
			if i > 0 && j > 0 && a == right[j-1] && left[i-1] == b {
				next[j+1] = min(next[j+1], older[j-1]+1)
			}
		}
		older, row, next = row, next, older
	}
	return row[len(right)]
}
