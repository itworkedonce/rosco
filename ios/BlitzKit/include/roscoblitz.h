// C ABI of the roscoblitz Rust static library (ios/BlitzKit/rust).
// One RoscoBlitzDoc per frame. Drive every call for a document from one serial
// queue. Coordinates are CSS pixels in the frame's own space.
#ifndef ROSCOBLITZ_H
#define ROSCOBLITZ_H

#include <stdbool.h>
#include <stddef.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct RoscoBlitzDoc RoscoBlitzDoc;
typedef void (*RoscoBlitzWakeCallback)(size_t doc_id);

/// Called from a network thread when a pending font or image for `doc_id` arrives.
void roscoblitz_set_wake_callback(RoscoBlitzWakeCallback callback);

RoscoBlitzDoc *roscoblitz_doc_new(const char *html, const char *base_url, uint32_t width, uint32_t height, float scale);
void roscoblitz_doc_free(RoscoBlitzDoc *doc);
size_t roscoblitz_doc_id(const RoscoBlitzDoc *doc);
void roscoblitz_doc_set_html(RoscoBlitzDoc *doc, const char *html);
void roscoblitz_doc_set_viewport(RoscoBlitzDoc *doc, uint32_t width, uint32_t height, float scale);
bool roscoblitz_doc_loading(const RoscoBlitzDoc *doc);

/// RGBA8, premultiplied alpha over white. Free with roscoblitz_buffer_free.
uint8_t *roscoblitz_doc_render(RoscoBlitzDoc *doc, uint32_t *out_width, uint32_t *out_height, size_t *out_len);
/// Same, with CSS animations advanced to `time` seconds.
uint8_t *roscoblitz_doc_render_at(RoscoBlitzDoc *doc, double time, uint32_t *out_width, uint32_t *out_height, size_t *out_len);
/// True when the document has running CSS animations or transitions.
bool roscoblitz_doc_is_animating(const RoscoBlitzDoc *doc);
/// Paint only the frame region (x, y, width, height in CSS px) at `scale` bitmap px per CSS px.
uint8_t *roscoblitz_doc_render_region(RoscoBlitzDoc *doc, float scale, float x, float y, float width, float height,
                                     uint32_t *out_width, uint32_t *out_height, size_t *out_len);
/// Same, with CSS animations advanced to `time` seconds.
uint8_t *roscoblitz_doc_render_region_at(RoscoBlitzDoc *doc, double time, float scale, float x, float y, float width,
                                        float height, uint32_t *out_width, uint32_t *out_height, size_t *out_len);
void roscoblitz_buffer_free(uint8_t *ptr, size_t len);

/// Node ids are opaque non-zero values; 0 means none.
uint64_t roscoblitz_doc_element_from_point(RoscoBlitzDoc *doc, float x, float y);
/// The element a tap there selects: its drawing, else the nearest element with a box.
uint64_t roscoblitz_doc_pick_from_point(RoscoBlitzDoc *doc, float x, float y);
uint64_t roscoblitz_doc_query_selector(const RoscoBlitzDoc *doc, const char *selector);
uint64_t roscoblitz_node_parent(const RoscoBlitzDoc *doc, uint64_t node);
/// out receives x, y, width, height in CSS pixels.
bool roscoblitz_node_rect(const RoscoBlitzDoc *doc, uint64_t node, float *out);
/// JSON: {id, tag, idAttr, classes, selector, text, parent, rect}. Free with roscoblitz_string_free.
char *roscoblitz_node_info(const RoscoBlitzDoc *doc, uint64_t node);
void roscoblitz_string_free(char *ptr);

#ifdef __cplusplus
}
#endif
#endif
