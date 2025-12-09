import logger from "@/common/logger";
import { buildApiUrl } from "@/common/utils/api-url";
import { getCurrencyFromSymbol } from "@/common/utils/currency";
import { createImageVariants } from "@/common/utils/image";
import { parseNumber } from "@/common/utils/number";
import { SearchItem, SearchResult } from "@/types/Search";
import { HTTPException } from "hono/http-exception";
import { parseHTML } from "linkedom";

export const search = async ({
  query,
  page = 1,
  amazonBase,
  amazonCountry,
}: {
  query: string;
  page?: number;
  amazonBase: string;
  amazonCountry: string;
}): Promise<SearchResult> => {
  try {
    // Build search URL with query parameters
    const searchUrl = new URL("/s", amazonBase);
    searchUrl.searchParams.append("k", query);
    if (page > 1) {
      searchUrl.searchParams.append("page", page.toString());
    }

    // Fetch the HTML search page
    const response = await fetch(searchUrl.toString(), {
      method: "GET",
      headers: {
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/91.0.4472.124 Safari/537.36",
        "Accept": "text/html,application/xhtml+xml,application/xml;q=0.9,image/webp,*/*;q=0.8",
        "Accept-Language": "en-US,en;q=0.5",
        "Accept-Encoding": "gzip, deflate, br",
        "Connection": "keep-alive",
        "Upgrade-Insecure-Requests": "1",
      },
    });

    if (!response.ok) {
      throw new HTTPException(response.status as any, {
        message: `Failed to fetch search results: ${response.statusText}`,
      });
    }

    const html = await response.text();
    const { document } = parseHTML(html);

    // Extract search results
    const searchResultElements = document.querySelectorAll('[data-component-type="s-search-result"]');
    
    const parsedSearchResults = Array.from(searchResultElements).map((element) => {
      const htmlContent = element.outerHTML;
      return parseSearch({ raw: htmlContent, amazonBase, amazonCountry });
    });
    
    const nonEmptyResults = parsedSearchResults.filter((r) => r) as SearchItem[];

    // Extract metadata from the page
    let totalResults = 0;
    
    // Try multiple selectors for result count
    const resultsTextElement = document.querySelector('[data-component-type="s-result-info"]');
    if (resultsTextElement) {
      const resultsText = resultsTextElement.textContent || "";
      // Match patterns like "1-16 of 1,000 results" or "Over 1,000 results"
      const match = resultsText.match(/(?:of|over)\s+([\d,]+)\s+results?/i) || 
                    resultsText.match(/([\d,]+)\s+results?/i);
      if (match) {
        totalResults = parseNumber(match[1]);
      }
    }

    // Try to find pagination info
    let currentPage = page;
    const currentPageElement = document.querySelector('.s-pagination-selected, [aria-current="page"]');
    if (currentPageElement) {
      const pageText = currentPageElement.textContent?.trim() || "";
      const parsedPage = parseInt(pageText);
      if (!isNaN(parsedPage)) {
        currentPage = parsedPage;
      }
    }

    const metadata = {
      totalResults,
      thisPageResults: nonEmptyResults.length,
      page: currentPage,
      query: query,
    };

    // Check if there's a next page
    const nextPageElement = document.querySelector('.s-pagination-next:not(.s-pagination-disabled)');
    const hasNextPage = nextPageElement !== null;

    const pagination = {
      nextPage: hasNextPage
        ? buildApiUrl({
            path: "/search",
            query: {
              query: query,
              page: (currentPage + 1).toString(),
            },
            amazonCountry,
          })
        : null,
      prevPage:
        currentPage === 1
          ? null
          : buildApiUrl({
              path: "/search",
              query: {
                query: query,
                page: (currentPage - 1).toString(),
              },
              amazonCountry,
            }),
    };

    return {
      metadata,
      pagination,
      results: nonEmptyResults,
    };
  } catch (error) {
    logger.error("Error in search service:", error);
    throw error;
  }
};

export const parseSearch = ({
  raw,
  amazonBase,
  amazonCountry,
}: {
  raw: string;
  amazonBase: string;
  amazonCountry: string;
}): SearchItem | null => {
  try {
    const { document } = parseHTML(`<html><body>${raw}</body></html>`);

    // Extracting the product ID (ASIN) - must be present
    const productElement = document.querySelector("[data-asin]");
    const productId = productElement
      ? productElement.getAttribute("data-asin")
      : null;

    if (!productId || productId === "") {
      return null;
    }

    // Extracting the title - try multiple selectors
    let titleElement = document.querySelector("h2 a span");
    if (!titleElement) {
      titleElement = document.querySelector("h2 a");
    }
    if (!titleElement) {
      titleElement = document.querySelector("h2 span");
    }
    const title = titleElement ? titleElement.textContent?.trim() : null;

    if (!title) {
      return null;
    }

    // Extracting the price - try multiple methods
    let price: string | null = null;
    let currency: string | null = null;

    // Method 1: Try a-offscreen (most reliable)
    const offscreenPrice = document.querySelector(".a-price .a-offscreen");
    if (offscreenPrice) {
      const priceText = offscreenPrice.textContent?.trim() || "";
      const match = priceText.match(/^([^\d]*)([\d,]+\.?\d*)/);
      if (match) {
        currency = match[1].trim();
        price = match[2].replace(/,/g, "");
      }
    }

    // Method 2: Try combining whole and fraction
    if (!price) {
      const priceWhole = document.querySelector(".a-price-whole");
      const priceFraction = document.querySelector(".a-price-fraction");
      const priceSymbol = document.querySelector(".a-price-symbol");
      
      if (priceWhole) {
        const wholeText = priceWhole.textContent?.trim().replace(/,/g, "") || "";
        const fractionText = priceFraction?.textContent?.trim() || "";
        currency = priceSymbol?.textContent?.trim() || "";
        price = wholeText + (fractionText ? "." + fractionText : "");
      }
    }

    // Method 3: Try getting from a-price span
    if (!price) {
      const priceSpans = document.querySelectorAll(".a-price span");
      for (const span of Array.from(priceSpans)) {
        const text = span.textContent?.trim() || "";
        const match = text.match(/([^\d]*)([\d,]+\.?\d*)/);
        if (match && match[2]) {
          currency = match[1].trim();
          price = match[2].replace(/,/g, "");
          break;
        }
      }
    }

    if (!price || !currency) {
      return null;
    }

    // Extracting the original price
    const originalPriceElement = document.querySelector(
      ".a-text-price .a-offscreen, .a-text-price span"
    );
    let originalPrice = originalPriceElement
      ? originalPriceElement.textContent?.trim()
      : null;
    
    if (originalPrice) {
      const match = originalPrice.match(/([\d,]+\.?\d*)/);
      if (match) {
        originalPrice = match[1].replace(/,/g, "");
      } else {
        originalPrice = price;
      }
    } else {
      originalPrice = price;
    }

    // Extracting the product Image
    const imageElement = document.querySelector(
      "img.s-image, [data-image-latency] img"
    ) as HTMLImageElement | null;
    let imageUrl = imageElement ? imageElement.src : null;
    
    // Try data-src if src is not available
    if (!imageUrl && imageElement) {
      imageUrl = imageElement.getAttribute("data-src") || imageElement.getAttribute("src") || null;
    }

    // Extracting the star rating
    let starRating = 0;
    const starRatingElement = document.querySelector("span.a-icon-alt, i.a-icon-star");
    if (starRatingElement) {
      const ratingText = starRatingElement.textContent || starRatingElement.getAttribute("aria-label") || "";
      const match = ratingText.match(/([\d.]+)/);
      if (match) {
        starRating = parseFloat(match[1]);
      }
    }

    // Extracting the total ratings
    let totalRatings = 0;
    const totalRatingsElement = document.querySelector("span.a-size-base.s-underline-text, a.a-link-normal span");
    if (totalRatingsElement) {
      const ratingsText = totalRatingsElement.textContent || "";
      totalRatings = parseNumber(ratingsText);
    }

    return {
      id: productId,
      productUrl: `${amazonBase}/dp/${productId}`,
      apiUrl: buildApiUrl({
        path: `/product/${productId}`,
        amazonCountry,
      }),
      title,
      image: createImageVariants(imageUrl),
      currency: getCurrencyFromSymbol(currency) as string,
      price: parseNumber(price),
      originalPrice: parseNumber(originalPrice),
      starRating: starRating,
      totalRatings: parseInt(totalRatings.toString()),
    };
  } catch (error) {
    // Only log unexpected errors (parsing errors, etc.)
    logger.error("Error parsing search result:", error);
    return null;
  }
};
