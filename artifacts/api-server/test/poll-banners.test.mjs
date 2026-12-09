import { describe, it, before, after } from "node:test";
import assert from "node:assert";
import { execFileSync } from "node:child_process";
import sharp from "sharp";

// TEST_BASE_URL must point to a running server with NODE_ENV=test
const BASE_URL = process.env.TEST_BASE_URL || "http://localhost:5000";
const TEST_USER_ID = "test-user-banner";
const ANOTHER_USER_ID = "another-user";

const createdShareIds = [];

// Create a test JPEG with EXIF metadata
// Note: Sharp 0.35.6 does NOT support writing GPS EXIF tags via withMetadata
// (GPS is in IFD3/GPS sub-IFD which sharp does not expose).
// This test verifies ALL metadata removal (orientation, density, any EXIF buffer).
// GPS removal will be verified manually on Replit dev with a real photo containing GPS data.
async function createJpegWithGPS() {
  // Create image with EXIF metadata (density and orientation are preserved by sharp)
  const image = await sharp({
    create: {
      width: 800,
      height: 400,
      channels: 3,
      background: { r: 100, g: 150, b: 200 },
    },
  })
    .withMetadata({
      density: 300,
      orientation: 6, // Rotate 90 CW
    })
    .jpeg({ quality: 90 })
    .toBuffer();

  return image;
}

describe("Poll Banner API", () => {
  let testPollShareId;
  let testPollId;
  let closedPollShareId;
  let closedPollId;

  before(async () => {
    // Create test poll (open) via HTTP API
    const createRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Test Banner Poll",
        note: "",
        candidates: ["2026/12/10 10:00", "2026/12/11 14:00"],
      }),
    });
    const poll = await createRes.json();
    testPollShareId = poll.shareId;
    testPollId = poll.id;
    createdShareIds.push(poll.shareId);

    // Create closed/confirmed poll via HTTP API
    const createClosedRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Test Closed Banner Poll",
        note: "",
        candidates: ["2026/12/15 10:00"],
      }),
    });
    const closedPoll = await createClosedRes.json();
    closedPollShareId = closedPoll.shareId;
    closedPollId = closedPoll.id;
    createdShareIds.push(closedPoll.shareId);

    // Confirm the poll to close it
    await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/confirm`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        candidateId: closedPoll.candidates[0].id,
      }),
    });
  });

  after(() => {
    // Cleanup: Delete test polls via psql (same pattern as polls.test.mjs)
    if (createdShareIds.length === 0) return;

    const values = createdShareIds
      .map((shareId) => `'${shareId.replaceAll("'", "''")}'`)
      .join(", ");
    
    try {
      execFileSync(
        "psql",
        [
          "-v",
          "ON_ERROR_STOP=1",
          "-c",
          `DELETE FROM polls WHERE share_id IN (${values})`,
        ],
        { stdio: "ignore" },
      );
    } catch (err) {
      // Ignore cleanup errors (test may have already deleted)
    }
  });

  it("should reject upload without authentication", async () => {
    const image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const res = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: { "Content-Type": "image/jpeg" },
      body: image,
    });

    assert.strictEqual(res.status, 401, "Should return 401 without auth");
  });

  it("should reject upload from non-owner", async () => {
    const image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const res = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": ANOTHER_USER_ID,
      },
      body: image,
    });

    assert.strictEqual(res.status, 403, "Should return 403 for non-owner");
  });

  it("should reject images larger than 5MB", async () => {
    // Create a 6MB image
    const largeImage = Buffer.alloc(6 * 1024 * 1024, 0xff);

    const res = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: largeImage,
    });

    assert.strictEqual(res.status, 413, "Should return 413 for oversized image");
  });

  it("should reject non-image files", async () => {
    const textFile = Buffer.from("This is not an image");

    const res = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: textFile,
    });

    assert.strictEqual(res.status, 400, "Should return 400 for non-image");
    const error = await res.json();
    assert.ok(
      error.error.includes("この形式の画像は使えません"),
      "Should have correct error message"
    );
  });

  it("should reject spoofed image type (magic byte validation)", async () => {
    // Invalid PNG (magic bytes but no valid IHDR chunk)
    const invalidPng = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]), // PNG signature
      Buffer.alloc(100, 0), // Invalid data - sharp will reject this
    ]);

    const res = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg", // Lying about type
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: invalidPng,
    });

    // Should reject because sharp cannot process this invalid image
    assert.strictEqual(res.status, 400, "Should reject invalid/corrupt image");
    const error = await res.json();
    assert.ok(
      error.error.includes("画像を読み込めませんでした"),
      "Should have image read error message"
    );
  });

  it("should remove all EXIF metadata (GPS removal verified manually with real photo)", async () => {
    const imageWithMetadata = await createJpegWithGPS();

    // Verify source image has EXIF metadata (orientation=6, density=300)
    const sourceMetadata = await sharp(imageWithMetadata).metadata();
    assert.strictEqual(sourceMetadata.orientation, 6, "Source should have orientation EXIF");
    assert.strictEqual(sourceMetadata.density, 300, "Source should have density metadata");
    assert.ok(sourceMetadata.exif, "Source should have EXIF buffer");

    // Upload
    const uploadRes = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: imageWithMetadata,
    });

    assert.strictEqual(uploadRes.status, 200, "Upload should succeed");

    // Download and check metadata
    const downloadRes = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`);
    assert.strictEqual(downloadRes.status, 200, "Download should succeed");

    const downloadedImage = Buffer.from(await downloadRes.arrayBuffer());
    const processedMetadata = await sharp(downloadedImage).metadata();

    // Should have no EXIF data at all
    assert.strictEqual(
      processedMetadata.exif,
      undefined,
      "Processed image should have no EXIF metadata"
    );
    
    // Should have no density metadata (stripped during processing)
    assert.strictEqual(
      processedMetadata.density,
      undefined,
      "Density metadata should be stripped"
    );

    // Orientation should be corrected and baked in (not in EXIF)
    // After rotate() auto-correction, orientation becomes undefined/1
    assert.ok(
      !processedMetadata.orientation || processedMetadata.orientation === 1,
      "Orientation should be default after auto-rotation and EXIF stripping"
    );

    assert.strictEqual(
      processedMetadata.format,
      "webp",
      "Should be converted to WebP"
    );
  });

  it("should accept upload after poll confirmation", async () => {
    const image = await sharp({
      create: { width: 600, height: 300, channels: 3, background: { r: 0, g: 255, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const res = await fetch(`${BASE_URL}/api/polls/${closedPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: image,
    });

    assert.strictEqual(res.status, 200, "Should accept upload after confirmation");
  });

  it("should cascade delete banner when poll is deleted", async () => {
    // Create a temporary poll via HTTP API
    const createRes = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Cascade Test",
        note: "",
        candidates: ["2026/12/20 10:00"],
      }),
    });
    const tempPoll = await createRes.json();
    const tempShareId = tempPoll.shareId;

    // Upload banner
    const image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 255, b: 0 } },
    })
      .jpeg()
      .toBuffer();

    const uploadRes = await fetch(`${BASE_URL}/api/polls/${tempShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: image,
    });
    assert.strictEqual(uploadRes.status, 200, "Banner upload should succeed");

    // Verify banner exists
    const getBefore = await fetch(`${BASE_URL}/api/polls/${tempShareId}/banner`);
    assert.strictEqual(getBefore.status, 200, "Banner should exist before poll deletion");

    // Delete poll via psql (same cleanup method)
    try {
      execFileSync(
        "psql",
        [
          "-v",
          "ON_ERROR_STOP=1",
          "-c",
          `DELETE FROM polls WHERE share_id = '${tempShareId.replaceAll("'", "''")}'`,
        ],
        { stdio: "ignore" },
      );
    } catch (err) {
      assert.fail("Failed to delete poll");
    }

    // Verify banner is cascade deleted (GET should return 404)
    const getAfter = await fetch(`${BASE_URL}/api/polls/${tempShareId}/banner`);
    assert.strictEqual(getAfter.status, 404, "Banner should be cascade deleted after poll deletion");
  });

  it("should accept various image dimensions", async () => {
    const dimensions = [
      { width: 800, height: 600 },
      { width: 1920, height: 1080 },
      { width: 500, height: 500 },
      { width: 1200, height: 630 },
    ];

    for (const dim of dimensions) {
      const image = await sharp({
        create: { width: dim.width, height: dim.height, channels: 3, background: { r: 128, g: 128, b: 128 } },
      })
        .jpeg()
        .toBuffer();

      const res = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
        method: "PUT",
        headers: {
          "Content-Type": "image/jpeg",
          "X-Test-User-Id": TEST_USER_ID,
        },
        body: image,
      });

      assert.strictEqual(
        res.status,
        200,
        `Should accept ${dim.width}x${dim.height} image`
      );
    }
  });

  it("should delete banner successfully", async () => {
    // First upload
    const image = await sharp({
      create: { width: 100, height: 100, channels: 3, background: { r: 255, g: 0, b: 255 } },
    })
      .jpeg()
      .toBuffer();

    await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: image,
    });

    // Delete
    const deleteRes = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`, {
      method: "DELETE",
      headers: {
        "X-Test-User-Id": TEST_USER_ID,
      },
    });

    assert.strictEqual(deleteRes.status, 204, "Delete should succeed");

    // Verify not found
    const getRes = await fetch(`${BASE_URL}/api/polls/${testPollShareId}/banner`);
    assert.strictEqual(getRes.status, 404, "Banner should not exist after delete");
  });

  it("should enforce rate limit on banner operations", async () => {
    // Create a fresh poll for this test to avoid consuming the shared poll's rate limit budget
    const rateLimitTestPoll = await fetch(`${BASE_URL}/api/polls`, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: JSON.stringify({
        title: "Rate Limit Test Poll",
        candidates: ["Candidate 1", "Candidate 2"],
      }),
    });
    const rateLimitPollData = await rateLimitTestPoll.json();
    createdShareIds.push(rateLimitPollData.shareId);

    const image = await sharp({
      create: { width: 50, height: 50, channels: 3, background: { r: 128, g: 128, b: 128 } },
    })
      .jpeg()
      .toBuffer();

    // Make 20 successful uploads (the limit)
    for (let i = 0; i < 20; i++) {
      const res = await fetch(`${BASE_URL}/api/polls/${rateLimitPollData.shareId}/banner`, {
        method: "PUT",
        headers: {
          "Content-Type": "image/jpeg",
          "X-Test-User-Id": TEST_USER_ID,
        },
        body: image,
      });
      assert.strictEqual(res.status, 200, `Upload ${i + 1} should succeed`);
    }

    // 21st should be rate limited
    const rateLimitedRes = await fetch(`${BASE_URL}/api/polls/${rateLimitPollData.shareId}/banner`, {
      method: "PUT",
      headers: {
        "Content-Type": "image/jpeg",
        "X-Test-User-Id": TEST_USER_ID,
      },
      body: image,
    });

    assert.strictEqual(rateLimitedRes.status, 429, "Should be rate limited");
    const error = await rateLimitedRes.json();
    assert.ok(
      error.error.includes("いったん受け付けを止めています"),
      "Should have Japanese rate limit error"
    );
  });
});
