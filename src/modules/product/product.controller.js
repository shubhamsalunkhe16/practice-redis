const productService = require("./product.service");
const { sendSuccess, sendError } = require("../../utils/response");

const getProducts = async (req, res) => {
  try {
    const result = await productService.getProducts(req.query);
    sendSuccess(res, result.products || result, 200, {
      pagination: result.pagination,
      _cache: result._cache,
    });
  } catch (error) {
    sendError(res, error.message, 500);
  }
};

const getProductById = async (req, res) => {
  try {
    const product = await productService.getProductById(req.params.id);
    if (!product) return sendError(res, "Product not found", 404);
    sendSuccess(res, product);
  } catch (error) {
    sendError(res, error.message, 500);
  }
};

const createProduct = async (req, res) => {
  try {
    const product = await productService.createProduct(req.body);
    sendSuccess(res, product, 201);
  } catch (error) {
    sendError(res, error.message, error.statusCode || 500);
  }
};

const updateProduct = async (req, res) => {
  try {
    const product = await productService.updateProduct(req.params.id, req.body);
    if (!product) return sendError(res, "Product not found", 404);
    sendSuccess(res, product);
  } catch (error) {
    sendError(res, error.message, error.statusCode || 500);
  }
};

const deleteProduct = async (req, res) => {
  try {
    const product = await productService.deleteProduct(req.params.id);
    if (!product) return sendError(res, "Product not found", 404);
    sendSuccess(res, { message: "Product deleted" });
  } catch (error) {
    sendError(res, error.message, 500);
  }
};

const getFeaturedProducts = async (req, res) => {
  try {
    const result = await productService.getFeaturedProducts();
    sendSuccess(res, result.products, 200, { _cache: result._cache });
  } catch (error) {
    sendError(res, error.message, 500);
  }
};

const getViewCount = async (req, res) => {
  try {
    const views = await productService.getViewCount(req.params.id);
    sendSuccess(res, { productId: req.params.id, views });
  } catch (error) {
    sendError(res, error.message, 500);
  }
};

module.exports = {
  getProducts,
  getProductById,
  createProduct,
  updateProduct,
  deleteProduct,
  getFeaturedProducts,
  getViewCount,
};
