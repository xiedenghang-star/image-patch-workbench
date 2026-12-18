const standardRatios = ['1:1', '4:5', '3:4', '2:3', '9:16', '5:4', '4:3', '3:2', '16:9', '21:9'];
const standardSizes = ['1K', '2K', '4K'];
export const ratios = [...standardRatios, '1:4', '4:1', '1:8', '8:1'];
export const defaultModel = 'banana-2.1';
export const defaultSize = '2K';

export const imageModels = {
  [defaultModel]: { label: 'Banana2.1', ratios, sizes: standardSizes, thinkingLevel: 'minimal' },
  'banana-3': { label: 'Banana3', ratios, sizes: [...standardSizes, '8K'], thinkingLevel: 'minimal' },
  'banana-pro': { label: 'Banana Pro', ratios: standardRatios, sizes: standardSizes },
};

export function getImageModel(id) {
  return typeof id === 'string' && Object.hasOwn(imageModels, id) ? imageModels[id] : null;
}
